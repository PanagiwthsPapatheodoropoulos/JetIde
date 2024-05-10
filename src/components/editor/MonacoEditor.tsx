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
