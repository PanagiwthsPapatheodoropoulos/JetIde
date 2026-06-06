import React from 'react';
import { IS_ELECTRON } from '../../../utils/keymap';
import { aiEditSelection } from '../../../utils/aiInline';
import { ideActions } from '../../../store/ideStore';

interface RegisterEditorActionsParams {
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
  runSaveActions: (editor: any, monaco: any, tab: any) => Promise<void>;
  onOptimizeImports: () => Promise<void>;
}

export function registerEditorActions({
  editor,
  monaco,
  getTab,
  workspacePathRef,
  apiRef,
  runSaveActions,
  onOptimizeImports,
}: RegisterEditorActionsParams): () => void {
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

  editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Enter, () => { editor.getAction('editor.action.quickFix')?.run(); });

  // Alt+O: Foo.h <-> Foo.cpp (clangd's switchSourceHeader, with a file-name fallback on the backend)
  editor.addAction({
    id: 'jetide.switchSourceHeader',
    label: 'Switch Header/Source',
    precondition: 'editorLangId == cpp || editorLangId == c',
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyO],
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 2.5,
    run: async (ed: any) => {
      const tab = getTab();
      if (!tab) return;
      try {
        const d = await (await fetch('/api/lsp/switchSourceHeader', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: tab.path, code: ed.getValue(), workspacePath: workspacePathRef.current }),
        })).json();
        if (d.success && d.filePath) window.dispatchEvent(new CustomEvent('jetide:open-definition', { detail: { filePath: d.filePath, line: 1, column: 1 } }));
        else ideActions.notify('No matching header / source file found');
      } catch { ideActions.notify('✗ Backend is not reachable'); }
    },
  });

  // Stage / unstage / revert the change hunk under the cursor (computed from the saved file, so we save first)
  for (const h of [
    { id: 'stage', label: 'Git: Stage Hunk', action: 'stage', order: 1 },
    { id: 'unstage', label: 'Git: Unstage Hunk', action: 'unstage', order: 2 },
    { id: 'revert', label: 'Git: Revert Hunk', action: 'revert', order: 3 },
  ] as const) {
    editor.addAction({
      id: `jetide.git.${h.id}Hunk`,
      label: h.label,
      contextMenuGroupId: '9_git',
      contextMenuOrder: h.order,
      run: async (ed: any) => {
        const tab = getTab();
        const pos = ed.getPosition();
        if (!tab || !pos || tab.isReadOnly) return;
        await apiRef.current.saveFile(tab.id);
        try {
          const d = await (await fetch('/api/git/hunk', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ repoPath: workspacePathRef.current, file: tab.path, line: pos.lineNumber, action: h.action }),
          })).json();
          ideActions.notify(d.success ? `✓ ${h.label.replace('Git: ', '')}` : `✗ ${d.output || 'Hunk operation failed'}`);
          window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
        } catch { ideActions.notify('✗ Backend is not reachable'); }
      },
    });
  }

  // Alt+Insert "Add Dependency…" – only offered inside pom.xml / build.gradle(.kts)
  const buildFileKey = editor.createContextKey('jetideBuildFile', false);
  const updateBuildKey = () => buildFileKey.set(/(^|[\\/])(pom\.xml|build\.gradle(\.kts)?)$/i.test(getTab()?.path || ''));
  updateBuildKey();
  const buildKeyDispose = editor.onDidChangeModel(updateBuildKey);
  editor.addAction({
    id: 'jetide.addDependency',
    label: 'Add Dependency…',
    precondition: 'jetideBuildFile || editorLangId == java || editorLangId == kotlin',
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Insert],
    contextMenuGroupId: '1_modification',
    contextMenuOrder: 1.7,
    run: () => { window.dispatchEvent(new CustomEvent('jetide:add-dependency')); },
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyO, () => { void onOptimizeImports(); });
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
    { id: 'inline', label: 'Inline…', kind: 'refactor.inline', key: IS_ELECTRON ? monaco.KeyCode.KeyN : 0 },   // Ctrl+Alt+N (the browser keymap already uses it for Go to File)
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
  editor.addAction({
    id: 'jetide.ai.edit',
    label: 'AI: Edit Selection…',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyI],
    contextMenuGroupId: '1_modification',
    contextMenuOrder: 1.6,
    run: (ed: any) => aiEditSelection(ed, monaco),
  });
  for (const s of [
    { id: 'right', label: 'Split Right', layout: 'right' as const },
    { id: 'down', label: 'Split Down', layout: 'down' as const },
    { id: 'quad', label: 'Split into 4 Panes', layout: 'quad' as const },
  ]) {
    editor.addAction({
      id: `jetide.split.${s.id}`,
      label: s.label,
      contextMenuGroupId: '9_split',
      contextMenuOrder: 1,
      run: () => apiRef.current.openSplit(s.layout),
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

  return () => {
    buildKeyDispose.dispose();
  };
}
