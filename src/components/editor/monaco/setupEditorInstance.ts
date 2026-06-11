import React from 'react';
import { setupAutoClosingTags, optimizeImports } from '../../../utils/monacoLspBridge';
import { GitBlameLine } from '../../../types/ide';
import { effectiveCombo, matches } from '../../../utils/keymap';
import { recordNav } from '../../../store/navStore';
import { attachEditorDebugging } from '../../../utils/editorDebug';
import { attachGutterNav } from '../../../utils/gutterNav';
import {
  registerEnhancedJavaSyntax,
  registerEnhancedCppSyntax,
  registerEnhancedTypeScriptSyntax,
} from '../../../utils/languageSyntax';
import { attachLspSyncHandlers } from './editorLspSync';
import { registerEditorActions } from './editorActions';

let isOpenerRegistered = false;

export interface SetupEditorInstanceParams {
  editor: any;
  monaco: any;
  getTab: () => any;
  workspacePathRef: React.MutableRefObject<string>;
  apiRef: React.MutableRefObject<{
    saveFile: (tabId: string) => Promise<void>;
    executeRun: (targetFilePathOrConfig?: any) => Promise<void>;
    openFile: (path: string, name: string, options?: any) => Promise<void>;
    setSearchEverywhereOpen: (open: boolean) => void;
    openSplit: (layout: 'right' | 'down' | 'quad') => void;
  }>;
  blameLinesRef: React.MutableRefObject<GitBlameLine[]>;
  gitLensEnabledRef: React.MutableRefObject<boolean>;
  setCursorPosition: (pos: { line: number; col: number }) => void;
  setGutterMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number } | null>>;
  renderInlineBlame: (editor: any, monacoInstance: any, lines: GitBlameLine[], enabled: boolean) => void;
  runSaveActions: (editor: any, monaco: any, tab: any) => Promise<void>;
}

export function attachEditorInstanceHandlers(params: SetupEditorInstanceParams): void {
  const {
    editor,
    monaco,
    getTab,
    workspacePathRef,
    apiRef,
    blameLinesRef,
    gitLensEnabledRef,
    setCursorPosition,
    setGutterMenu,
    renderInlineBlame,
    runSaveActions,
  } = params;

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
  const detachGutterNav = attachGutterNav(
    editor,
    monaco,
    getTab,
    () => workspacePathRef.current,
    (filePath: string, line: number, column = 1) => {
      const curTab = getTab();
      const norm = (p?: string) => (p || '').replace(/\\/g, '/').toLowerCase();
      if (curTab?.path && norm(curTab.path) === norm(filePath)) {
        editor.revealPositionInCenter({ lineNumber: line, column });
        editor.setPosition({ lineNumber: line, column });
        editor.focus();
        return;
      }
      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      void apiRef.current.openFile(filePath, fileName).then(() => {
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { filePath, line, column } }));
        }, 80);
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { filePath, line, column } }));
        }, 250);
      });
    }
  );
  // These registrations are global (one-time per language) so only call per opened language.
  // Java historically pre-registered all three; keep that behaviour.
  {
    const lang = getTab()?.language;
    if (lang === 'java') {
      registerEnhancedJavaSyntax(monaco);
      registerEnhancedCppSyntax(monaco);
      registerEnhancedTypeScriptSyntax(monaco);
    } else if (lang === 'cpp' || lang === 'c') {
      registerEnhancedCppSyntax(monaco);
    } else if (lang === 'typescript' || lang === 'javascript' || lang === 'typescriptreact' || lang === 'javascriptreact') {
      registerEnhancedTypeScriptSyntax(monaco);
    }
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

  let paramHintTimer: any = null;
  const updateParameterHints = (pos: { lineNumber: number; column: number }) => {
    clearTimeout(paramHintTimer);
    paramHintTimer = setTimeout(() => {
      const model = editor.getModel();
      if (!model) return;
      const line = model.getLineContent(pos.lineNumber);
      const prefix = line.slice(0, pos.column - 1);
      let depth = 0;
      let inParens = false;
      for (let i = prefix.length - 1; i >= 0; i--) {
        const ch = prefix[i];
        if (ch === ')') depth++;
        else if (ch === '(') {
          if (depth === 0) {
            inParens = true;
            break;
          }
          depth--;
        }
      }
      if (inParens) {
        editor.trigger('keyboard', 'editor.action.triggerParameterHints', {});
      }
    }, 90);
  };

  editor.onDidChangeCursorPosition((e: any) => {
    if (!e?.position) return;
    setCursorPosition({ line: e.position.lineNumber, col: e.position.column });
    const navTab = getTab();
    if (navTab) {
      const vr = editor.getVisibleRanges?.()[0];
      recordNav(navTab.path, navTab.name, e.position.lineNumber, Math.max(8, vr ? vr.endLineNumber - vr.startLineNumber : 0));
    }
    updateParameterHints(e.position);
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
    const targetPath = e.detail?.filePath;
    const norm = (p?: string) => (p || '').replace(/\\/g, '/').toLowerCase();
    const thisTab = getTab();
    if (targetPath && thisTab?.path && norm(thisTab.path) !== norm(targetPath)) return;
    const active = (window as any).__jetide_active_editor;
    if (line && typeof line === 'number' && (active === editor || !active || targetPath)) {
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

  const detachLspSync = attachLspSyncHandlers({ editor, monaco, getTab, workspacePathRef });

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

  const detachActions = registerEditorActions({
    editor,
    monaco,
    getTab,
    workspacePathRef,
    apiRef,
    runSaveActions,
    onOptimizeImports: handleOptimizeImports,
  });

  const tab = getTab();
  editor.updateOptions({ readOnly: Boolean(tab?.isReadOnly || tab?.isDecompiled) });

  editor.onDidDispose(() => {
    window.removeEventListener('jetide:reveal-line', handleReveal);
    window.removeEventListener('jetide:goto-line', handleGoToLine);
    window.removeEventListener('jetide:set-content', handleSetContent as EventListener);
    window.removeEventListener('jetide:reload-tab', handleReloadTab);
    window.removeEventListener('jetide:optimize-imports', handleOptimizeImports);
    window.removeEventListener('jetide:format-code', handleFormatCode);
    cancelAnimationFrame(blameFrame);
    clearTimeout(blameTimer);
    contextMenuDispose.dispose();
    keyDispose.dispose();
    detachLspSync();
    detachActions();
    detachDebug();
    detachGutterNav();
  });
}
