import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import Editor, { BeforeMount } from '@monaco-editor/react';
import { useIDE } from '../../context/IDEContext';
import {
  registerDynamicLspProviders,
  setupAutoClosingTags,
  scanModelUnresolvedSymbols,
  optimizeImports,
  setupLspDiagnosticsListener,
  registerSemanticTokens,
} from '../../utils/monacoLspBridge';
import { installDiagnosticsBridge } from '../../utils/diagnostics';
import { WelcomeScreen } from './WelcomeScreen';
import { JetIDELogo } from '../icons/JetBrainsIcons';
import { getFileIcon } from '../icons/FileIcons';
import { X, GitCommit, Eye, EyeOff } from 'lucide-react';
import { GitBlameGutter } from './GitBlameGutter';
import { Breadcrumbs } from './Breadcrumbs';
import { DiffViewerModal } from './DiffViewerModal';
import { ImageViewer } from './ImageViewer';
import { MarkdownPreview } from './MarkdownPreview';
import { GitBlameLine } from '../../types/ide';
import { resolveBlameForCurrentLine, computeGutterChanges } from '../../utils/blameSync';
import { tabStore, useTabContent } from '../../store/tabStore';
// Single source of truth for "languages with a real language server" (see utils/lspLanguages.ts)
import { LSP_LANGS } from '../../utils/lspLanguages';
import { MONACO_THEME, themeColor } from '../../theme/themeManager';
import { effectiveCombo, matches, useKeymapVersion } from '../../utils/keymap';
import { recordNav } from '../../store/navStore';
import { attachEditorDebugging } from '../../utils/editorDebug';
import { registerExtraProviders } from '../../utils/extraProviders';
import { registerLspExtras } from '../../utils/lspExtras';
import { registerTestLens } from '../../utils/testLens';
import { registerEnhancedJavaSyntax } from '../../utils/languageSyntax';
import { noteSynced, isSynced, resetSynced } from '../../utils/monacoLspBridge';
import { monacoOptionsFrom, readStoredSettings } from '../../utils/editorSettings';

// HEAD revision cache for the VCS gutter: `git show` spawns a process, so we never run it
// per keystroke - the original content only changes on commit / checkout.
const HEAD_CACHE_TTL_MS = 4000;

function readEditorSettings(): Record<string, unknown> {
  return monacoOptionsFrom(readStoredSettings());
}

const EDITOR_OPTIONS: any = {
  fontFamily: '"JetBrains Mono", Consolas, monospace',
  fontSize: 13.5,
  lineHeight: 22,
  letterSpacing: 0,
  minimap: { enabled: true, maxColumn: 80, renderCharacters: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  smoothScrolling: true,
  renderLineHighlight: 'all',
  renderLineHighlightOnlyWhenFocus: false,
  bracketPairColorization: { enabled: true },
  'semanticHighlighting.enabled': true,
  guides: { bracketPairs: true, indentation: true },
  quickSuggestions: { other: true, comments: false, strings: true },
  suggestOnTriggerCharacters: true,
  acceptSuggestionOnEnter: 'on',
  tabCompletion: 'on',
  parameterHints: { enabled: true, cycle: true },
  hover: { enabled: true, delay: 300 },
  wordBasedSuggestions: 'off',   // enabled per-model below only for languages that have no provider
  // Snippet-kind items (JDT.LS postfix templates) are compared BEFORE the fuzzy score, so they can never outrank real members.
  snippetSuggestions: 'bottom',
  suggestSelection: 'first',
  suggest: {
    localityBonus: false,            // words near the cursor must not reorder the language server's own ranking
    shareSuggestSelections: false,
    filterGraceful: true,
    snippetsPreventQuickSuggestions: false,
    preview: false,
  },
  formatOnType: true,
  formatOnPaste: true,
  glyphMargin: true,
  folding: true,
  foldingHighlight: true,
  stickyScroll: { enabled: true, maxLineCount: 3 },
  find: {
    seedSearchStringFromSelection: 'always',
    autoFindInSelection: 'never',
    addExtraSpaceOnTop: false,
    loop: true,
    globalFindClipboard: false,
  },
};

// Build a proper, percent-encoded file:// URI (a raw `C:\x` would make "c" the URI scheme).
const toModelUri = (p: string): string => {
  if (!p) return 'file:///untitled';
  if (/^file:\/\//i.test(p)) return p;
  const n = p.replace(/\\/g, '/');
  const enc = n.split('/').map((s) => (/^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
  return n.startsWith('/') ? `file://${enc}` : `file:///${enc}`;
};

let isOpenerRegistered = false;

export const MonacoEditor: React.FC = () => {
  const {
    activeTab,
    updateTabContent,
    saveFile,
    executeRun,
    setSearchEverywhereOpen,
    workspacePath,
    isSplit,
    splitTab,
    setSplitTabId,
    closeSplitView,
    tabs,
    setCursorPosition,
    openFile,
  } = useIDE();

  useKeymapVersion();
  const editorRef = useRef<any>(null);
  const splitEditorRef = useRef<any>(null);
  const gutterDecorationsRef = useRef<any>(null);
  const headContentCacheRef = useRef<Map<string, { content: string; timestamp: number }>>(new Map());

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const workspacePathRef = useRef(workspacePath);
  workspacePathRef.current = workspacePath;
  const splitTabRef = useRef(splitTab);
  splitTabRef.current = splitTab;

  // Editor commands are registered once per mount; keep their closures fresh.
  const apiRef = useRef({ saveFile, executeRun, openFile, setSearchEverywhereOpen });
  apiRef.current = { saveFile, executeRun, openFile, setSearchEverywhereOpen };

  const [blameLines, setBlameLines] = useState<GitBlameLine[]>([]);
  const blameLinesRef = useRef<GitBlameLine[]>([]);
  blameLinesRef.current = blameLines;
  const blameUserRef = useRef('');

  const [blameBaseContent, setBlameBaseContent] = useState('');
  const blameBaseContentRef = useRef('');
  blameBaseContentRef.current = blameBaseContent;

  const [mdPreviewMode, setMdPreviewMode] = useState<'editor' | 'split' | 'preview'>('editor');
  const [isBlameAnnotated, setIsBlameAnnotated] = useState(false);
  useEffect(() => {
    const toggle = () => setIsBlameAnnotated((p) => !p);
    window.addEventListener('jetide:toggle-annotate', toggle);
    return () => window.removeEventListener('jetide:toggle-annotate', toggle);
  }, []);
  // Subscribes to nothing (no re-render per keystroke) unless the Annotate gutter or Markdown preview is open.
  const liveContent = useTabContent((isBlameAnnotated || (activeTab?.language === 'markdown' && mdPreviewMode !== 'editor')) ? activeTab?.id : undefined);

  const [gitLensEnabled, setGitLensEnabled] = useState(true);
  const gitLensEnabledRef = useRef(gitLensEnabled);
  gitLensEnabledRef.current = gitLensEnabled;
  const [gutterMenu, setGutterMenu] = useState<{ x: number; y: number } | null>(null);
  const [diffModalState, setDiffModalState] = useState<{ isOpen: boolean; filePath: string | null; refName?: string }>({
    isOpen: false,
    filePath: null,
  });

  const monacoRef = useRef<any>(null);
  const [editorVersion, setEditorVersion] = useState(0);

  const renderInlineBlame = useCallback((editor: any, monacoInstance: any, lines: GitBlameLine[], enabled: boolean) => {
    if (!editor || !monacoInstance) return;
    const model = editor.getModel();
    if (!model || model.isDisposed()) return;

    // Models survive tab switches: never reuse a decoration collection across models.
    if (editor.__gitlens_model !== model) {
      editor.__gitlens_decorations?.clear?.();
      editor.__gitlens_decorations = null;
      editor.__gitlens_last = null;
      editor.__gitlens_model = model;
    }
    if (!editor.__gitlens_decorations && editor.createDecorationsCollection) {
      editor.__gitlens_decorations = editor.createDecorationsCollection([]);
    }
    const collection = editor.__gitlens_decorations;

    if (!enabled || !lines || lines.length === 0) { collection?.clear?.(); editor.__gitlens_last = null; return; }

    const pos = editor.getPosition();
    if (!pos) return;                 // transient: keep what is shown instead of flashing it away

    const line = pos.lineNumber;
    const blame = resolveBlameForCurrentLine(lines, blameBaseContentRef.current, model.getValue(), line);
    // edited / new lines have no blame yet: show the GitLens "uncommitted" text instead of nothing
    const uncommitted = !blame || blame.hash.startsWith('0000000');
    const text = uncommitted
      ? `    ${blameUserRef.current || 'You'}, now \u2022 Uncommitted changes`
      : `    ${blame!.author}, ${blame!.relativeTime} \u2022 ${blame!.summary}`;

    // Same line, same text, decoration still alive: re-setting it is exactly what made the text blink while typing.
    const last = editor.__gitlens_last;
    if (last && last.line === line && last.text === text && collection && collection.length > 0) return;

    const maxCol = model.getLineMaxColumn(line);
    editor.__gitlens_rendering = true;
    collection?.set([
      {
        // whole-line range that grows with typing: an empty range at the line end collapses/moves on every keystroke
        range: new monacoInstance.Range(line, 1, line, maxCol),
        options: {
          description: 'jetide-gitlens-inline-blame',
          isWholeLine: false,
          showIfCollapsed: true,
          stickiness: monacoInstance.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges,
          after: {
            content: text,
            inlineClassName: 'jetide-gitlens-inline-blame',
            cursorStops: monacoInstance.editor.InjectedTextCursorStops?.None ?? 1,
          },
        },
      },
    ]);
    editor.__gitlens_rendering = false;
    editor.__gitlens_last = { line, text };
  }, []);

  // Close gutter context menu on click or escape
  useEffect(() => {
    if (!gutterMenu) return;
    const handleClose = () => setGutterMenu(null);
    const handleDown = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('[data-ctx-menu]')) setGutterMenu(null); };
    const handleKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setGutterMenu(null); };
    window.addEventListener('mousedown', handleDown, true);
    window.addEventListener('wheel', handleClose, true);
    window.addEventListener('blur', handleClose);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleDown, true);
      window.removeEventListener('wheel', handleClose, true);
      window.removeEventListener('blur', handleClose);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [gutterMenu]);

  const editorConfigRef = useRef<Record<string, string>>({});
  useEffect(() => {
    editorConfigRef.current = {};                       // never apply the previous file's rules while this one loads
    if (!activeTab?.path) return;
    const filePath = activeTab.path;
    let alive = true;
    fetch(`/api/fs/editorconfig?file=${encodeURIComponent(filePath)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive || !d.success || !d.config) return;
        const c: Record<string, string> = d.config;
        editorConfigRef.current = c;
        const monaco = monacoRef.current;
        const model = monaco?.editor.getModel(monaco.Uri.parse(toModelUri(filePath)));
        if (!model || model.isDisposed()) return;
        const opts: { tabSize?: number; insertSpaces?: boolean } = {};
        const size = parseInt(c.indent_size === 'tab' ? c.tab_width : (c.indent_size ?? c.tab_width), 10);
        if (size > 0 && size <= 16) opts.tabSize = size;
        if (c.indent_style === 'tab') opts.insertSpaces = false;
        else if (c.indent_style === 'space') opts.insertSpaces = true;
        if (Object.keys(opts).length) model.updateOptions(opts);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [activeTab?.path, editorVersion]);

  const runSaveActions = async (editor: any, monaco: any, tab: any) => {
    if (!editor || !monaco || !tab || tab.isReadOnly || tab.isDecompiled) return;
    const model = editor.getModel();
    if (!model || model.isDisposed()) return;

    const ec = editorConfigRef.current || {};
    const settings = readStoredSettings();
    const flag = (key: string, fallback: boolean) => (key in ec ? ec[key] === 'true' : fallback);   // an explicit "false" in .editorconfig wins
    const formatOnSave = settings.formatOnSave === true || ec['format_on_save'] === 'true';
    const trimTrailing = flag('trim_trailing_whitespace', settings.trimTrailingWhitespace === true);
    const insertFinalNewline = flag('insert_final_newline', settings.insertFinalNewline === true);

    if (trimTrailing) {
      editor.getAction('editor.action.trimTrailingWhitespace')?.run();
    }
    if (formatOnSave) {
      await editor.getAction('editor.action.formatDocument')?.run();
    }
    if (insertFinalNewline) {
      const text = model.getValue();
      if (text && !text.endsWith('\n') && !text.endsWith('\r\n')) {
        const eol = model.getEOL();
        const last = model.getLineCount();
        const col = model.getLineMaxColumn(last);
        model.pushEditOperations([], [{ range: new monaco.Range(last, col, last, col), text: eol }], () => null);
      }
    }
  };

  // Git blame for the active file (refetched on tab switch and git-refresh)
  useEffect(() => {
    setBlameLines([]);                // never show the previous file's blame while the new one loads
    setBlameBaseContent('');
    if (!activeTab?.path || !workspacePath) return;

    let isMounted = true;
    const filePath = activeTab.path;
    const fetchBlame = () => {
      fetch(`/api/git/blame?path=${encodeURIComponent(workspacePath)}&file=${encodeURIComponent(filePath)}`)
        .then((res) => res.json())
        .then((data) => {
          if (!isMounted) return;
          if (data.success && Array.isArray(data.lines)) {
            blameUserRef.current = typeof data.userName === 'string' ? data.userName : '';
            setBlameLines(data.lines);
            setBlameBaseContent(
              typeof data.content === 'string' ? data.content : tabStore.getContent(activeTabRef.current?.id ?? '')
            );
          } else {
            setBlameLines([]);
            setBlameBaseContent('');
          }
        })
        .catch(() => {
          if (isMounted) { setBlameLines([]); setBlameBaseContent(''); }
        });
    };

    fetchBlame();
    window.addEventListener('jetide:git-refresh', fetchBlame);
    return () => {
      isMounted = false;
      window.removeEventListener('jetide:git-refresh', fetchBlame);
    };
  }, [activeTab?.path, workspacePath]);

  // Inline blame decorations
  useEffect(() => {
    const mon = monacoRef.current || (window as any).monaco;
    if (!mon) return;
    if (editorRef.current) renderInlineBlame(editorRef.current, mon, blameLines, gitLensEnabled);
    if (splitEditorRef.current) renderInlineBlame(splitEditorRef.current, mon, blameLines, gitLensEnabled);
  }, [blameLines, gitLensEnabled, activeTab?.path, activeTab?.id, renderInlineBlame, editorVersion]);

  // Read-only mode for libraries / decompiled files (both panes)
  useEffect(() => {
    if (editorRef.current && activeTab) {
      editorRef.current.updateOptions({ readOnly: Boolean(activeTab.isReadOnly || activeTab.isDecompiled) });
    }
  }, [activeTab?.id, activeTab?.isReadOnly, activeTab?.isDecompiled, editorVersion]);

  useEffect(() => {
    if (splitEditorRef.current && splitTab) {
      splitEditorRef.current.updateOptions({ readOnly: Boolean(splitTab.isReadOnly || splitTab.isDecompiled) });
    }
  }, [splitTab?.id, splitTab?.isReadOnly, splitTab?.isDecompiled, editorVersion]);

  // Cross-file Go to Definition navigation
  useEffect(() => {
    const handleOpenDef = async (e: any) => {
      const { filePath, line, column } = e.detail || {};
      if (!filePath) return;
      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      await openFile(filePath, fileName);
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line: line || 1, column: column || 1 } }));
      }, 80);
    };
    window.addEventListener('jetide:open-definition', handleOpenDef);
    return () => window.removeEventListener('jetide:open-definition', handleOpenDef);
  }, [openFile]);

  const [userEditorOptions, setUserEditorOptions] = useState<Record<string, unknown>>(() => readEditorSettings());
  useEffect(() => {
    const onChange = () => setUserEditorOptions(readEditorSettings());
    window.addEventListener('jetide:settings-changed', onChange);
    return () => window.removeEventListener('jetide:settings-changed', onChange);
  }, []);
  const editorOptions = useMemo(() => ({ ...EDITOR_OPTIONS, ...userEditorOptions }), [userEditorOptions]);

  // Real-time VCS gutter (HEAD comparison). Driven by the Monaco model, so typing never re-renders React.
  useEffect(() => {
    const editor = editorRef.current;
    gutterDecorationsRef.current?.clear?.();
    gutterDecorationsRef.current = null;
    if (!editor || !activeTab?.path || !workspacePath) return;

    const filePath = activeTab.path;
    let cancelled = false;
    let timer: any = null;
    let head: string | null = null;

    const apply = () => {
      const monaco = (window as any).monaco;
      const model = editor.getModel();
      if (cancelled || !monaco || !model || model.isDisposed()) return;
      if (!gutterDecorationsRef.current) gutterDecorationsRef.current = editor.createDecorationsCollection([]);
      if (head === null) { gutterDecorationsRef.current.clear(); return; }
      const diffs = computeGutterChanges(head, model.getValue());
      gutterDecorationsRef.current.set(
        diffs.map((d) => ({
          range: new monaco.Range(d.startLine, 1, d.endLine, 1),
          options: {
            isWholeLine: true,
            linesDecorationsClassName:
              d.type === 'added' ? 'jb-gutter-added' : d.type === 'deleted' ? 'jb-gutter-deleted' : 'jb-gutter-modified',
            overviewRuler: {
              color: d.type === 'added' ? themeColor('vcsAdded') : d.type === 'deleted' ? themeColor('vcsDeleted') : themeColor('blue'),
              position: monaco.editor.OverviewRulerLane.Left,
            },
          },
        }))
      );
    };

    const loadHead = async (force = false) => {
      const cacheKey = `${filePath}|HEAD`;
      const cached = headContentCacheRef.current.get(cacheKey);
      if (!force && cached && Date.now() - cached.timestamp < HEAD_CACHE_TTL_MS) { head = cached.content; apply(); return; }
      try {
        const res = await fetch(
          `/api/git/file-at-head?path=${encodeURIComponent(workspacePath)}&file=${encodeURIComponent(filePath)}&ref=HEAD`
        );
        const data = await res.json();
        if (cancelled) return;
        if (data.success && data.existsInHead && data.content !== undefined) {
          headContentCacheRef.current.set(cacheKey, { content: data.content, timestamp: Date.now() });
          head = data.content;
        } else {
          headContentCacheRef.current.delete(cacheKey);
          head = null;
        }
        apply();
      } catch {}
    };

    const onEdit = editor.onDidChangeModelContent(() => { clearTimeout(timer); timer = setTimeout(apply, 250); });
    const onRepo = () => { void loadHead(true); };
    window.addEventListener('jetide:git-refresh', onRepo);
    window.addEventListener('jetide:theme-changed', apply);       // overview-ruler colours follow the theme
    timer = setTimeout(() => void loadHead(), 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      onEdit.dispose();
      window.removeEventListener('jetide:git-refresh', onRepo);
      window.removeEventListener('jetide:theme-changed', apply);
    };
  }, [activeTab?.path, workspacePath, editorVersion]);

  // Stable ref to the latest tabs without making effects depend on their identity.
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // Warm up only the LSP-backed languages actually open, keyed on a stable string.
  const warmKey = useMemo(
    () => Array.from(new Set(
      [activeTab?.language, splitTab?.language].filter((l): l is string => !!l && LSP_LANGS.has(l))
    )).sort().join(','),
    [activeTab?.language, splitTab?.language]
  );

  useEffect(() => {
    if (!warmKey) return;
    const warm = () => {
      for (const lang of warmKey.split(',')) {
        const t = [activeTabRef.current, splitTabRef.current, ...tabsRef.current].find((x) => x?.language === lang);
        const filePath = t?.path || '';
        const fallbackDir = filePath ? filePath.replace(/[/\\][^/\\]+$/, '') : '';
        fetch('/api/lsp/warmup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ language: lang, workspacePath: workspacePath || fallbackDir, filePath }),
        })
          .then(() => window.dispatchEvent(new CustomEvent('lsp-status-update')))
          .catch(() => {});
      }
    };
    warm();
    // coming back to the window: wake a hibernated server (and reset its idle timer) before the first keystroke
    const onFocus = () => { if (!document.hidden) warm(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [warmKey, workspacePath]);

  // Models outlive tab switches (undo history + view state): dispose the ones whose tab was closed.
  useEffect(() => {
    const monaco = monacoRef.current || (window as any).monaco;
    if (!monaco) return;
    const open = new Set(tabs.map((t) => monaco.Uri.parse(toModelUri(t.path)).toString()));
    const attached = new Set(monaco.editor.getEditors().map((e: any) => e.getModel()?.uri.toString()));
    for (const m of monaco.editor.getModels()) {
      if (m.uri.scheme !== 'file') continue;                 // leaves diff-editor (inmemory) models alone
      const key = m.uri.toString();
      if (!open.has(key) && !attached.has(key)) m.dispose();
    }
  }, [tabs, activeTab?.id]);

  // <Editor defaultLanguage> only applies at model creation: apply status-bar language changes here.
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    const pairs: Array<[any, any]> = [[editorRef.current, activeTab], [splitEditorRef.current, splitTab]];
    for (const [ed, tab] of pairs) {
      const model = ed?.getModel?.();
      if (model && tab && model.getLanguageId() !== tab.language) monaco.editor.setModelLanguage(model, tab.language);
    }
  }, [activeTab?.id, activeTab?.language, splitTab?.id, splitTab?.language, editorVersion]);

  // Word-based suggestions are what Monaco shows when our providers return nothing (cold server,
  // empty answer): every word in the file, e.g. "RestController" after `n.`.
  // Keep them only for languages that have no completion provider at all (markdown, yaml, sql ...).
  useEffect(() => {
    const pairs: Array<[any, any]> = [[editorRef.current, activeTab], [splitEditorRef.current, splitTab]];
    for (const [ed, tab] of pairs) {
      if (!ed || !tab) continue;
      ed.updateOptions({ wordBasedSuggestions: LSP_LANGS.has(tab.language) ? 'off' : 'currentDocument' });
    }
  }, [activeTab?.id, activeTab?.language, splitTab?.id, splitTab?.language, editorVersion, editorOptions]);

  // font / size changed in Settings: re-measure once the (possibly lazily loaded) font is really there
  useEffect(() => {
    const mon = monacoRef.current || (window as any).monaco;
    const first = String(editorOptions.fontFamily ?? '').split(',')[0].trim();
    (async () => {
      try {
        await document.fonts?.load(`${editorOptions.fontSize ?? 13.5}px ${first}`);
        await document.fonts?.ready;
        mon?.editor.remeasureFonts();
      } catch {}
    })();
  }, [editorOptions]);

  const handleEditorBeforeMount: BeforeMount = (monaco) => {
    registerDynamicLspProviders(monaco, () => workspacePathRef.current);
    registerExtraProviders(monaco, () => workspacePathRef.current);     // Tailwind swatches + Cargo crate lens
    registerLspExtras(monaco, () => workspacePathRef.current);
    registerTestLens(monaco);
    registerEnhancedJavaSyntax(monaco);
    installDiagnosticsBridge(monaco);
    setupLspDiagnosticsListener(monaco);
    registerSemanticTokens(monaco, () => workspacePathRef.current);

    monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
      target: monaco.languages.typescript.ScriptTarget.ESNext,
      allowNonTextExtensions: true,
      moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      module: monaco.languages.typescript.ModuleKind.ESNext,
      noEmit: true,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
      allowJs: true,
      checkJs: false,
    });
    const diagnosticsOptions = {
      noSemanticValidation: true,
      noSyntaxValidation: true,
      noSuggestionDiagnostics: true,
    };
    monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions(diagnosticsOptions);
    monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions(diagnosticsOptions);

    // The real LSP server is the sole authoritative provider.
    const modeConfig = {
      completionItems: false, hovers: false, definitions: false, references: false, documentSymbols: false,
      documentHighlights: false, rename: false, diagnostics: false, signatureHelp: false, codeActions: false,
      documentFormattingEdits: false, documentRangeFormattingEdits: false, onTypeFormattingEdits: false,
    };
    monaco.languages.typescript.javascriptDefaults.setModeConfiguration(modeConfig);
    monaco.languages.typescript.typescriptDefaults.setModeConfiguration(modeConfig);

    const off = {
      completionItems: false, hovers: false, documentSymbols: false, documentHighlights: false,
      rename: false, diagnostics: false, documentFormattingEdits: false, documentRangeFormattingEdits: false,
      definitions: false, references: false, codeActions: false,
    };
    const disable = (d: any) => { try { d?.setModeConfiguration?.({ ...d.modeConfiguration, ...off }); } catch {} };
    const L: any = monaco.languages;
    disable(L.css?.cssDefaults); disable(L.css?.scssDefaults); disable(L.css?.lessDefaults);
    disable(L.html?.htmlDefaults); disable(L.json?.jsonDefaults);
  };

  const setupEditorInstance = (editor: any, monaco: any, getTab: () => any) => {
    (window as any).__jetide_active_editor = editor;
    // Monaco measures glyph widths once; if the web font arrives later the caret drifts. Re-measure when it's ready.
    try {
      const fi = editor.getOption(monaco.editor.EditorOption.fontInfo);
      void document.fonts?.load(`${fi.fontSize}px ${fi.fontFamily}`).catch(() => {});
      void document.fonts?.ready.then(() => monaco.editor.remeasureFonts());
    } catch {}
    editor.onDidFocusEditorText?.(() => { (window as any).__jetide_active_editor = editor; });
    editor.onDidFocusEditorWidget?.(() => { (window as any).__jetide_active_editor = editor; });

    setupAutoClosingTags(editor, monaco);
    const detachDebug = attachEditorDebugging(editor, monaco, getTab);
    if (getTab()?.language === 'java') {
      registerEnhancedJavaSyntax(monaco);
    }

    // Ctrl+Click / F12 navigation to other files
    if (!isOpenerRegistered) {
      isOpenerRegistered = true;
      monaco.editor.registerEditorOpener({
        openCodeEditor(_source: any, resource: any, selectionOrPosition: any) {
          const targetPath = resource.fsPath || resource.path;
          if (!targetPath) return false;
          const fileName = targetPath.split(/[\\/]/).pop() || targetPath;
          apiRef.current.openFile(targetPath, fileName).then(() => {
            const line = selectionOrPosition?.lineNumber || selectionOrPosition?.startLineNumber || 1;
            const column = selectionOrPosition?.column || selectionOrPosition?.startColumn || 1;
            setTimeout(() => {
              window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line, column } }));
            }, 60);
          });
          return true;
        },
      });
    }

    // Render on the next frame (no 80-150ms gap where the text is missing), coalescing cursor + content events.
    let blameFrame = 0;
    let blameTimer: any = null;
    const scheduleBlame = () => {
      if (blameFrame) return;
      blameFrame = requestAnimationFrame(() => {
        blameFrame = 0;
        renderInlineBlame(editor, monaco, blameLinesRef.current, gitLensEnabledRef.current);
      });
    };
    // typing: leave the existing decoration alone, refresh once the user pauses
    const scheduleBlameAfterTyping = () => { clearTimeout(blameTimer); blameTimer = setTimeout(scheduleBlame, 250); };
    editor.onDidChangeCursorPosition((e: any) => {
      if (!e?.position) return;
      setCursorPosition({ line: e.position.lineNumber, col: e.position.column });
      const navTab = getTab();
      if (navTab) {
        const vr = editor.getVisibleRanges?.()[0];
        recordNav(navTab.path, navTab.name, e.position.lineNumber, Math.max(8, vr ? vr.endLineNumber - vr.startLineNumber : 0));
      }
      if (e.reason === 3 /* CursorChangeReason.Explicit: click / arrows */) scheduleBlame(); else scheduleBlameAfterTyping();
    });
    editor.onDidChangeModelContent(scheduleBlameAfterTyping);

    // Intercept navigation keys before Monaco's internal commands consume them
    const keyDispose = editor.onKeyDown((e: any) => {
      const b = e.browserEvent as KeyboardEvent;
      if (matches(b, effectiveCombo('navBack'))) {
        e.preventDefault(); e.stopPropagation();
        window.dispatchEvent(new CustomEvent('jetide:run-action', { detail: 'navBack' }));
      } else if (matches(b, effectiveCombo('navForward'))) {
        e.preventDefault(); e.stopPropagation();
        window.dispatchEvent(new CustomEvent('jetide:run-action', { detail: 'navForward' }));
      }
    });
    // Safety net: if Monaco ever drops the decoration while editing, put it back immediately.
    editor.onDidChangeModelDecorations(() => {
      if (editor.__gitlens_rendering || blameFrame) return;
      const c = editor.__gitlens_decorations;
      if (c && c.length === 0 && gitLensEnabledRef.current && blameLinesRef.current.length) scheduleBlame();
    });

    // Reload by path: every open tab has its own model, not only the active one.
    const handleReloadTab = (e: any) => {
      const { path: reloadedPath, content: newContent } = e.detail || {};
      if (!reloadedPath || newContent === undefined) return;
      const norm = (p: string) => (p || '').replace(/\\/g, '/').toLowerCase();
      const target = norm(reloadedPath);
      for (const m of monaco.editor.getModels()) {
        if (m.uri.scheme !== 'file' || norm(m.uri.fsPath) !== target) continue;
        const old = m.getValue();
        if (old === newContent) continue;
        // minimal edit: keeps cursor, scroll position and undo history
        const max = Math.min(old.length, newContent.length);
        let s = 0;
        while (s < max && old.charCodeAt(s) === newContent.charCodeAt(s)) s++;
        let e = 0;
        while (e < max - s && old.charCodeAt(old.length - 1 - e) === newContent.charCodeAt(newContent.length - 1 - e)) e++;
        const a = m.getPositionAt(s), b = m.getPositionAt(old.length - e);
        m.pushEditOperations([], [{ range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: newContent.slice(s, newContent.length - e) }], () => null);
      }
    };
    window.addEventListener('jetide:reload-tab', handleReloadTab);

    const handleReveal = (e: any) => {
      const line = e.detail?.line;
      const column = e.detail?.column || 1;
      if (line && typeof line === 'number' && (window as any).__jetide_active_editor === editor) {
        editor.revealPositionInCenter({ lineNumber: line, column });
        editor.setPosition({ lineNumber: line, column });
        editor.focus();
      }
    };
    window.addEventListener('jetide:reveal-line', handleReveal);

    // Right-click on the gutter -> Annotate with Git Blame
    const contextMenuDispose = editor.onContextMenu((e: any) => {
      const t = e.target?.type;
      if (
        t === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS ||
        t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        t === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS
      ) {
        e.event.preventDefault();
        e.event.stopPropagation();
        setGutterMenu({ x: e.event.posx, y: e.event.posy });
      }
    });

    let syncTimer: any = null;
    const pushSync = () => {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        const tab = getTab();
        const model = editor.getModel();
        if (!tab || !model || model.isDisposed() || !LSP_LANGS.has(tab.language)) return;
        if (tab.isReadOnly || tab.isDecompiled) return;
        const sentVersion = model.getVersionId();
        const sentUri = model.uri.toString();
        if (isSynced(sentUri, sentVersion)) return;            // the completion request already delivered this version
        fetch('/api/lsp/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            language: tab.language,
            filePath: tab.path,
            code: model.getValue(),
            workspacePath: workspacePathRef.current,
          }),
        }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.synced) noteSynced(sentUri, sentVersion); }).catch(() => {});
      }, 300);
    };
    pushSync();
    const syncDispose = editor.onDidChangeModelContent(pushSync);
    const syncModelDispose = editor.onDidChangeModel(pushSync);     // a newly activated tab must reach the language server
    window.addEventListener('jetide:backend-up', pushSync);          // fresh backend has no copy of the open buffers
    let wasUp = new Set<string>();
    const onLspUp = (e: Event) => {
      const list: Array<{ language: string; status: string }> = (e as CustomEvent).detail || [];
      const up = new Set(list.filter((s) => s.status === 'running' || s.status === 'indexing').map((s) => s.language));
      const fresh = [...up].some((l) => !wasUp.has(l));     // a server just (re)appeared: it has none of our buffers
      wasUp = up;
      if (fresh) { resetSynced(); pushSync(); }
    };
    window.addEventListener('lsp-status-push', onLspUp);

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, async () => {
      const tab = getTab();
      if (!tab) return;
      await runSaveActions(editor, monaco, tab);
      apiRef.current.saveFile(tab.id);
    });

    const selectedOrWord = (): string => {
      const selection = editor.getSelection();
      const model = editor.getModel();
      if (!model || !selection) return '';
      let text = model.getValueInRange(selection);
      if (!text) {
        const word = model.getWordAtPosition(selection.getPosition());
        if (word) text = word.word;
      }
      return text || '';
    };

    // Ctrl+F: Monaco's built-in command (seeded from the selection by `seedSearchStringFromSelection`).

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => {
      window.dispatchEvent(new CustomEvent('jetide:find-in-files', { detail: { query: selectedOrWord(), mode: 'find' } }));
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyR, () => {
      window.dispatchEvent(new CustomEvent('jetide:find-in-files', { detail: { query: selectedOrWord(), mode: 'replace' } }));
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyH, () => {
      editor.getAction('editor.action.startFindReplaceAction')?.run();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyR, () => {
      editor.getAction('editor.action.startFindReplaceAction')?.run();
    });
    editor.addCommand(monaco.KeyCode.F3, () => { editor.getAction('editor.action.nextMatchFindAction')?.run(); });
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F3, () => { editor.getAction('editor.action.previousMatchFindAction')?.run(); });

    const handleGoToLine = () => {
      if ((window as any).__jetide_active_editor === editor) editor.getAction('editor.action.gotoLine')?.run();
    };
    window.addEventListener('jetide:goto-line', handleGoToLine);

    // Line separator switch (CRLF <-> LF) coming from the Status Bar
    const handleSetContent = (e: any) => {
      const tab = getTab();
      if (!tab || !e?.detail || e.detail.tabId !== tab.id) return;
      const model = editor.getModel();
      if (!model) return;
      editor.pushUndoStop();
      model.pushEOL(e.detail.eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      editor.pushUndoStop();
    };
    window.addEventListener('jetide:set-content', handleSetContent as EventListener);

    // Optimize Imports (Ctrl+Alt+O): real language server first, regex only as an offline fallback
    const handleOptimizeImports = async () => {
      if ((window as any).__jetide_active_editor !== editor) return;
      const currentTab = getTab();
      const model = editor.getModel();
      if (!currentTab || !model) return;
      const code = model.getValue();
      const versionBefore = model.getVersionId();
      const norm = (p: string) => (p || '').replace(/\\/g, '/').toLowerCase();

      try {
        const last = model.getLineCount();
        const res = await fetch('/api/lsp/codeAction', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            language: currentTab.language,
            filePath: currentTab.path,
            code,
            workspacePath: workspacePathRef.current,
            only: ['source.organizeImports'],
            range: { startLine: 1, startCol: 1, endLine: last, endCol: model.getLineMaxColumn(last) },
          }),
        });
        const data = await res.json();
        if (data.success && Array.isArray(data.actions)) {
          if (model.isDisposed() || model.getVersionId() !== versionBefore) return;   // user kept typing: don't apply stale edits
          const here = norm(model.uri.fsPath);
          const edits: any[] = [];
          for (const act of data.actions) {
            for (const [uri, list] of Object.entries<any[]>(act.edit?.changes ?? {})) {
              if (norm(monaco.Uri.parse(uri).fsPath) !== here) continue;
              for (const te of list) {
                edits.push({
                  range: new monaco.Range(te.range.start.line + 1, te.range.start.character + 1, te.range.end.line + 1, te.range.end.character + 1),
                  text: te.newText || '',
                  forceMoveMarkers: true,
                });
              }
            }
            if (edits.length) break;
          }
          if (edits.length) {
            editor.pushUndoStop();
            editor.executeEdits('organize-imports', edits);
            editor.pushUndoStop();
          }
          return;      // the server answered (even "nothing to do"): never second-guess it with the regex fallback
        }
      } catch {}

      const optimized = optimizeImports(code, currentTab.language || '');
      if (optimized !== code && !model.isDisposed() && model.getVersionId() === versionBefore) {
        editor.executeEdits('optimize-imports', [{ range: model.getFullModelRange(), text: optimized, forceMoveMarkers: true }]);
        editor.pushUndoStop();
      }
    };
    window.addEventListener('jetide:optimize-imports', handleOptimizeImports);

    const handleFormatCode = () => {
      if ((window as any).__jetide_active_editor === editor) editor.getAction('editor.action.formatDocument')?.run();
    };
    window.addEventListener('jetide:format-code', handleFormatCode);

    // Debounced unresolved-symbol scan
    let unresolvedScanTimer: any = null;
    const triggerUnresolvedScan = () => {
      clearTimeout(unresolvedScanTimer);
      unresolvedScanTimer = setTimeout(() => {
        const model = editor.getModel();
        if (model && !model.isDisposed()) scanModelUnresolvedSymbols(monaco, model, workspacePathRef.current);
      }, 350);
    };
    triggerUnresolvedScan();
    const modelContentChangeDispose = editor.onDidChangeModelContent(triggerUnresolvedScan);
    const modelChangeDispose = editor.onDidChangeModel(triggerUnresolvedScan);
    window.addEventListener('lsp-status-update', triggerUnresolvedScan);

    editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Enter, () => { editor.getAction('editor.action.quickFix')?.run(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyO, () => { void handleOptimizeImports(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyB, () => { editor.getAction('editor.action.goToImplementation')?.run(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyB, () => { editor.getAction('editor.action.goToTypeDefinition')?.run(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyT, () => { editor.getAction('editor.action.refactor')?.run(); });
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F6, () => { editor.getAction('editor.action.rename')?.run(); });
    // IntelliJ-style refactorings. Kinds are hierarchical, so whatever the running server offers shows up:
    // one match applies directly, several open Monaco's picker.
    for (const r of [
      { id: 'extractMethod', label: 'Extract Method / Function…', kind: 'refactor.extract.function', key: monaco.KeyCode.KeyM },
      { id: 'extractVariable', label: 'Extract Variable…', kind: 'refactor.extract.variable', key: monaco.KeyCode.KeyV },
      { id: 'extractConstant', label: 'Extract Constant…', kind: 'refactor.extract.constant', key: monaco.KeyCode.KeyC },
      { id: 'extractField', label: 'Extract Field…', kind: 'refactor.extract.field', key: monaco.KeyCode.KeyF },
      { id: 'inline', label: 'Inline…', kind: 'refactor.inline', key: 0 },
      { id: 'move', label: 'Move…', kind: 'refactor.move', key: 0 },
    ]) {
      editor.addAction({
        id: `jetide.refactor.${r.id}`,
        label: r.label,
        contextMenuGroupId: '1_modification',
        contextMenuOrder: 1.5,
        keybindings: r.key ? [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | r.key] : undefined,
        run: () => { editor.trigger('jetide', 'editor.action.codeAction', { kind: r.kind, apply: 'ifSingle' }); },
      });
    }
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, () => { editor.getAction('editor.action.copyLinesDownAction')?.run(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, () => { editor.getAction('editor.action.deleteLines')?.run(); });
    editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyJ, () => { editor.getAction('editor.action.addSelectionToNextFindMatch')?.run(); });   // IntelliJ's multi-cursor key
    editor.addCommand(monaco.KeyCode.F2, () => { editor.getAction('editor.action.marker.next')?.run(); });
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F2, () => { editor.getAction('editor.action.marker.prev')?.run(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL, () => { editor.getAction('editor.action.formatDocument')?.run(); });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyA, () => { apiRef.current.setSearchEverywhereOpen(true); });

    editor.addAction({
      id: 'jetide.compareWithClipboard',
      label: 'Compare with Clipboard',
      contextMenuGroupId: '9_cutcopypaste',
      contextMenuOrder: 4,
      run: async (ed: any) => {
        try {
          const clipText = await navigator.clipboard.readText();
          const curTab = getTab();
          window.dispatchEvent(new CustomEvent('jetide:compare', {
            detail: {
              originalTitle: 'Clipboard',
              originalText: clipText,
              modifiedTitle: curTab?.name || 'Current Editor',
              modifiedText: ed.getValue(),
              language: curTab?.language,
              filePath: curTab?.path,
            }
          }));
        } catch {}
      }
    });

    // VCS shortcuts (Monaco would otherwise use Ctrl+K as a chord prefix and Ctrl+Shift+K for "delete line")
    const fire = (name: string) => () => window.dispatchEvent(new CustomEvent('jetide:shortcut', { detail: name }));
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, fire('commit'));
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyK, fire('push'));
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Backquote, fire('branches'));
    editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Backquote, fire('git-menu'));

    const tab = getTab();
    editor.updateOptions({ readOnly: Boolean(tab?.isReadOnly || tab?.isDecompiled) });

    const onLspPush = (e: Event) => {
      const pending = (window as any).__jetide_pending_suggest;
      const servers: Array<{ status: string }> = (e as CustomEvent).detail || [];
      if (pending && Date.now() - pending < 90_000 && servers.some((s) => s.status === 'running') && editor.hasTextFocus?.()) {
        (window as any).__jetide_pending_suggest = 0;
        editor.trigger('jetide', 'editor.action.triggerSuggest', {});
      }
    };
    window.addEventListener('lsp-status-push', onLspPush);

    editor.onDidDispose(() => {
      window.removeEventListener('lsp-status-push', onLspPush);
      window.removeEventListener('jetide:reveal-line', handleReveal);
      window.removeEventListener('jetide:goto-line', handleGoToLine);
      window.removeEventListener('jetide:set-content', handleSetContent as EventListener);
      window.removeEventListener('jetide:reload-tab', handleReloadTab);
      window.removeEventListener('jetide:optimize-imports', handleOptimizeImports);
      window.removeEventListener('jetide:format-code', handleFormatCode);
      window.removeEventListener('lsp-status-update', triggerUnresolvedScan);
      window.removeEventListener('jetide:backend-up', pushSync);
      window.removeEventListener('lsp-status-push', onLspUp);
      clearTimeout(unresolvedScanTimer);
      clearTimeout(syncTimer);
      cancelAnimationFrame(blameFrame);
      clearTimeout(blameTimer);
      syncDispose.dispose();
      syncModelDispose.dispose();
      modelContentChangeDispose.dispose();
      modelChangeDispose.dispose();
      contextMenuDispose.dispose();
      keyDispose.dispose();
      detachDebug();
    });
  };

  if (!activeTab) {
    if (!workspacePath) return <WelcomeScreen />;

    const projectName = workspacePath.split(/[\\/]/).pop() || 'Project';
    const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
      <kbd className="text-white font-mono text-[11px] bg-jb-sidebar px-2 py-0.5 rounded border border-jb-border w-fit">{children}</kbd>
    );
    const rows: Array<[string, string]> = [
      ['Search Everywhere', 'Double Shift'],
      ['Find in Files', effectiveCombo('findInFiles') || '—'],
      ['Run Code', effectiveCombo('run') || '—'],
      ['Project Tree', effectiveCombo('toolProject') || '—'],
      ['Commit Window', effectiveCombo('toolCommit') || '—'],
      ['Terminal', effectiveCombo('toggleTerminal') || '—'],
    ];

    return (
      <div className="flex-1 w-full h-full bg-jb-bg flex flex-col items-center justify-center select-none text-jb-textDim font-sans p-6">
        <div className="flex flex-col items-center max-w-md w-full">
          <JetIDELogo className="w-16 h-16 opacity-20 mb-6 grayscale hover:grayscale-0 transition-all cursor-pointer" />
          <div className="text-[14px] font-medium text-jb-textMuted mb-6 flex items-center gap-2">
            <span className="text-white font-semibold">{projectName}</span>
            <span className="text-jb-textDim">&bull;</span>
            <span>JetIDE Universal</span>
          </div>
          <div className="w-full bg-jb-panel/50 border border-jb-border/60 rounded-lg p-5 shadow-lg backdrop-blur-sm">
            <div className="grid grid-cols-[140px_auto] gap-x-4 gap-y-2.5 text-[12px] items-center">
              {rows.map(([label, keys]) => (
                <React.Fragment key={label}>
                  <span className="text-right text-jb-textDim">{label}</span>
                  <Kbd>{keys}</Kbd>
                </React.Fragment>
              ))}
            </div>
          </div>
          <div className="mt-6 text-[12px] text-jb-textDim text-center">
            Open a file from the{' '}
            <span className="text-jb-blue font-medium cursor-pointer hover:underline" onClick={() => setSearchEverywhereOpen(true)}>
              Project View
            </span>{' '}
            or press <Kbd>Double Shift</Kbd>
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Shared pieces (identical in single and split mode)
  // ---------------------------------------------------------------------------
  const breadcrumbBar = (
    <div className="flex items-center justify-between bg-[#26282b] border-b border-jb-border/70 pr-2 shrink-0">
      <Breadcrumbs filePath={activeTab.path} workspacePath={workspacePath} language={activeTab.language} />
      <div className="flex items-center gap-1 shrink-0 py-0.5">
        {(activeTab.language === 'markdown' || activeTab.name.endsWith('.md')) && !activeTab.isImage && (
          <div className="flex items-center gap-0.5 bg-jb-sidebar border border-jb-border rounded px-1 py-0.5 mr-1">
            <button
              onClick={() => setMdPreviewMode('editor')}
              className={`px-1.5 py-0.5 rounded text-[10.5px] transition-colors ${mdPreviewMode === 'editor' ? 'bg-jb-bg text-white font-medium' : 'text-jb-textDim hover:text-white'}`}
              title="Editor only"
            >
              Editor
            </button>
            <button
              onClick={() => setMdPreviewMode('split')}
              className={`px-1.5 py-0.5 rounded text-[10.5px] transition-colors ${mdPreviewMode === 'split' ? 'bg-jb-bg text-white font-medium' : 'text-jb-textDim hover:text-white'}`}
              title="Editor & Preview side-by-side"
            >
              Split
            </button>
            <button
              onClick={() => setMdPreviewMode('preview')}
              className={`px-1.5 py-0.5 rounded text-[10.5px] transition-colors ${mdPreviewMode === 'preview' ? 'bg-jb-bg text-white font-medium' : 'text-jb-textDim hover:text-white'}`}
              title="Preview only"
            >
              Preview
            </button>
          </div>
        )}
        <button
          onClick={handleToggleGitLens}
          className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] transition-colors ${
            gitLensEnabled
              ? 'text-jb-text hover:text-white hover:bg-jb-hover'
              : 'text-jb-textDim/50 hover:text-jb-textDim hover:bg-jb-hover'
          }`}
          title={`GitLens line blame: ${gitLensEnabled ? 'Enabled' : 'Disabled'}`}
        >
          {gitLensEnabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );

  const readOnlyBanner = !activeTab.isImage && (activeTab.isDecompiled || activeTab.isReadOnly) && (
    <div className="h-6 bg-[#2d2f34] border-b border-jb-border px-3 flex items-center justify-between text-[11px] text-jb-textDim select-none shrink-0">
      <div className="flex items-center gap-1.5 truncate">
        <span className="text-jb-amber text-[10px]">🔒</span>
        <span className="text-jb-text font-mono text-[10.5px] truncate">
          {activeTab.decompiledBanner || 'Read-only library file. Editing is disabled.'}
        </span>
      </div>
      <span className="text-[9.5px] font-semibold text-jb-textDim uppercase tracking-wider bg-[#222427] px-1.5 py-0.5 rounded border border-[#3b3e43] shrink-0">
        Read-Only
      </span>
    </div>
  );

  const blameGutter = !activeTab.isImage && isBlameAnnotated && (
    <GitBlameGutter
      editor={editorRef.current}
      blameLines={blameLines}
      baseContent={blameBaseContent}
      currentContent={liveContent}
      onClose={() => setIsBlameAnnotated(false)}
      onOpenDiff={(hash) => setDiffModalState({ isOpen: true, filePath: activeTab.path, refName: `${hash}^` })}
    />
  );

  const primaryEditor = activeTab.isImage ? (
    <ImageViewer filePath={activeTab.path} fileName={activeTab.name} />
  ) : (activeTab.language === 'markdown' || activeTab.name.endsWith('.md')) && mdPreviewMode === 'preview' ? (
    <MarkdownPreview content={liveContent} filePath={activeTab.path} />
  ) : (activeTab.language === 'markdown' || activeTab.name.endsWith('.md')) && mdPreviewMode === 'split' ? (
    <div className="flex-1 w-full h-full flex flex-row overflow-hidden">
      <div className="flex-1 h-full relative overflow-hidden border-r border-jb-border">
        <Editor
          path={toModelUri(activeTab.path)}
          height="100%"
          width="100%"
          keepCurrentModel
          defaultLanguage={activeTab.language}
          defaultValue={tabStore.getContent(activeTab.id)}
          theme={MONACO_THEME}
          beforeMount={handleEditorBeforeMount}
          onMount={(editor, monaco) => {
            editorRef.current = editor;
            monacoRef.current = monaco;
            gutterDecorationsRef.current = null;
            setEditorVersion((v) => v + 1);
            setupEditorInstance(editor, monaco, () => activeTabRef.current);
          }}
          onChange={(value) => {
            if (value !== undefined) updateTabContent(activeTab.id, value);
          }}
          options={editorOptions}
        />
      </div>
      <div className="flex-1 h-full relative overflow-hidden">
        <MarkdownPreview content={liveContent} filePath={activeTab.path} />
      </div>
    </div>
  ) : (
    <Editor
      path={toModelUri(activeTab.path)}
      height="100%"
      width="100%"
      keepCurrentModel
      defaultLanguage={activeTab.language}
      defaultValue={tabStore.getContent(activeTab.id)}
      theme={MONACO_THEME}
      beforeMount={handleEditorBeforeMount}
      onMount={(editor, monaco) => {
        editorRef.current = editor;
        monacoRef.current = monaco;
        gutterDecorationsRef.current = null;
        setEditorVersion((v) => v + 1);
        setupEditorInstance(editor, monaco, () => activeTabRef.current);
      }}
      onChange={(value) => {
        if (value !== undefined) updateTabContent(activeTab.id, value);
      }}
      options={editorOptions}
    />
  );

  const gutterContextMenu = gutterMenu && (
    <div
      data-ctx-menu
      className="fixed z-[350] bg-[#2b2d30] border border-[#43454b] rounded shadow-2xl py-1 px-1 min-w-[210px] text-[12.5px] font-sans text-jb-text select-none animate-in fade-in zoom-in-95 duration-75"
      style={{ left: gutterMenu.x, top: gutterMenu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        onClick={() => { setIsBlameAnnotated((prev) => !prev); setGutterMenu(null); }}
        className="w-full px-3 py-1.5 text-left hover:bg-[#3574f0] hover:text-white rounded flex items-center justify-between group transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <GitCommit className="w-3.5 h-3.5 text-jb-blue group-hover:text-white" />
          <span>{isBlameAnnotated ? 'Close Annotations' : 'Annotate with Git Blame'}</span>
        </div>
        {isBlameAnnotated && <span className="text-[11px] text-jb-green font-bold ml-2">✓</span>}
      </button>
    </div>
  );

  const diffModal = (
    <DiffViewerModal
      isOpen={diffModalState.isOpen}
      onClose={() => setDiffModalState({ isOpen: false, filePath: null })}
      filePath={diffModalState.filePath}
      refName={diffModalState.refName}
    />
  );

  // ---------------------------------------------------------------------------
  // Side-by-side split mode
  // ---------------------------------------------------------------------------
  if (isSplit && splitTab) {
    return (
      <div className="flex-1 w-full h-full flex flex-col overflow-hidden bg-jb-bg">
        {breadcrumbBar}
        {readOnlyBanner}

        <div className="flex-1 w-full h-full flex flex-row overflow-hidden">
          {/* LEFT PANE */}
          <div className="flex-1 min-w-0 h-full flex flex-col border-r border-jb-border relative">
            <div className="h-7 bg-jb-sidebar/80 border-b border-jb-border/60 px-3 flex items-center justify-between text-[11px] text-jb-textDim shrink-0 select-none">
              <div className="flex items-center gap-1.5 truncate">
                {getFileIcon(activeTab.name)}
                <span className="text-white font-medium truncate">{activeTab.name}</span>
              </div>
              <span className="text-jb-textDim opacity-50 truncate text-[10.5px] max-w-[200px]">{activeTab.path}</span>
            </div>
            <div className="flex-1 w-full h-full flex flex-row relative overflow-hidden">
              {blameGutter}
              <div className="flex-1 h-full relative overflow-hidden">{primaryEditor}</div>
            </div>
          </div>

          {/* RIGHT PANE */}
          <div className="flex-1 min-w-0 h-full flex flex-col relative bg-jb-bg">
            <div className="h-7 bg-jb-sidebar/80 border-b border-jb-border/60 px-2 flex items-center justify-between text-[11px] shrink-0 select-none">
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 mr-2">
                {tabs.map((t) => {
                  const isSelected = t.id === splitTab.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => setSplitTabId(t.id)}
                      className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] transition-colors shrink-0 ${
                        isSelected
                          ? 'bg-jb-bg text-white font-medium border border-jb-border/80 shadow-sm'
                          : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/60'
                      }`}
                      title={t.path}
                    >
                      <span className="scale-90 shrink-0">{getFileIcon(t.name)}</span>
                      <span className="truncate max-w-[120px]">{t.name}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={closeSplitView}
                  className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors"
                  title="Close Split View"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 w-full h-full relative overflow-hidden">
              {splitTab.isImage ? (
                <ImageViewer filePath={splitTab.path} fileName={splitTab.name} />
              ) : (
                <Editor
                  path={toModelUri(splitTab.path)}
                  height="100%"
                  width="100%"
                  keepCurrentModel
                  defaultLanguage={splitTab.language}
                  defaultValue={tabStore.getContent(splitTab.id)}
                  theme={MONACO_THEME}
                  beforeMount={handleEditorBeforeMount}
                  onMount={(editor, monaco) => {
                    splitEditorRef.current = editor;
                    monacoRef.current = monaco;
                    setEditorVersion((v) => v + 1);
                    setupEditorInstance(editor, monaco, () => splitTabRef.current);
                  }}
                  onChange={(value) => {
                    if (value !== undefined) updateTabContent(splitTab.id, value);
                  }}
                  options={editorOptions}
                />
              )}
            </div>
          </div>
        </div>

        {gutterContextMenu}
        {diffModal}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Single editor mode
  // ---------------------------------------------------------------------------
  return (
    <div className="flex-1 w-full h-full flex flex-col relative overflow-hidden bg-jb-bg">
      {breadcrumbBar}
      {readOnlyBanner}
      <div className="flex-1 w-full h-full flex flex-row relative overflow-hidden">
        {blameGutter}
        <div className="flex-1 h-full relative overflow-hidden">{primaryEditor}</div>
      </div>
      {gutterContextMenu}
      {diffModal}
    </div>
  );

  // (declared below the returns on purpose: function declarations are hoisted)
  function handleToggleGitLens() {
    setGitLensEnabled((p) => !p);
  }
};