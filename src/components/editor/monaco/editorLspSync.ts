import React from 'react';
import {
  scanModelUnresolvedSymbols,
  noteSynced,
  isSynced,
  resetSynced,
} from '../../../utils/monacoLspBridge';
import { LSP_LANGS } from '../../../utils/lspLanguages';

interface AttachLspSyncParams {
  editor: any;
  monaco: any;
  getTab: () => any;
  workspacePathRef: React.MutableRefObject<string>;
}

export function attachLspSyncHandlers({
  editor,
  monaco,
  getTab,
  workspacePathRef,
}: AttachLspSyncParams): () => void {
  type Delta = { o: number; l: number; t: string };
  let syncTimer: any = null;
  let pendingBatches: Delta[][] = [];      // one entry per Monaco edit event (offsets are relative to the text before that event)
  let needFull = true;                     // first sync, tab switch, backend restart, programmatic setValue
  const post = (body: object) =>
    fetch('/api/lsp/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const pushSync = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      const tab = getTab();
      const model = editor.getModel();
      if (!tab || !model || model.isDisposed() || !LSP_LANGS.has(tab.language)) return;
      if (tab.isReadOnly || tab.isDecompiled) return;
      const sentUri = model.uri.toString();
      if (isSynced(sentUri, model.getVersionId())) { pendingBatches = []; needFull = false; return; }   // the completion request already delivered this version
      const base = { language: tab.language, filePath: tab.path, workspacePath: workspacePathRef.current };
      let d: any = null;
      let version = model.getVersionId();
      if (!needFull && pendingBatches.length > 0 && pendingBatches.length <= 200) {
        const batches = pendingBatches;
        pendingBatches = [];
        const expectLen = model.getValueLength();            // taken in the same tick as the batches
        d = await post({ ...base, batches, expectLen });
        if (d?.needCode) d = null;                           // server out of step: fall back to the full text
      }
      if (!d?.synced) {
        pendingBatches = [];
        version = model.getVersionId();                      // version + text captured together
        d = await post({ ...base, code: model.getValue() });
      }
      needFull = !d?.synced;
      if (d?.synced) noteSynced(sentUri, version);
    }, 300);
  };
  const forceFull = () => { needFull = true; pendingBatches = []; pushSync(); };
  pushSync();
  const syncDispose = editor.onDidChangeModelContent((e: any) => {
    if (e.isFlush) { needFull = true; pendingBatches = []; }
    else if (!needFull) {
      pendingBatches.push(e.changes.map((c: any) => ({ o: c.rangeOffset, l: c.rangeLength, t: c.text })));
      if (pendingBatches.length > 500) { needFull = true; pendingBatches = []; }
    }
    pushSync();
  });
  const syncModelDispose = editor.onDidChangeModel(forceFull);     // a newly activated tab must reach the language server
  window.addEventListener('jetide:backend-up', forceFull);          // fresh backend has no copy of the open buffers
  let wasUp = new Set<string>();
  const onLspUp = (e: Event) => {
    const list: Array<{ language: string; status: string }> = (e as CustomEvent).detail || [];
    const up = new Set(list.filter((s) => s.status === 'running' || s.status === 'indexing').map((s) => s.language));
    const fresh = [...up].some((l) => !wasUp.has(l));     // a server just (re)appeared: it has none of our buffers
    wasUp = up;
    if (fresh) { resetSynced(); forceFull(); }
  };
  window.addEventListener('lsp-status-push', onLspUp);

  // Debounced unresolved-symbol scan
  let unresolvedScanTimer: any = null;
  const triggerUnresolvedScan = () => {
    clearTimeout(unresolvedScanTimer);
    unresolvedScanTimer = setTimeout(() => {
      const model = editor.getModel();
      if (model && !model.isDisposed()) scanModelUnresolvedSymbols(monaco, model, workspacePathRef.current);
    }, 500);  // was 350 — give the LSP a moment to index before we scan
  };
  // Delay the first scan so rapid tab-switching doesn't fire N scans for files the user passed through.
  unresolvedScanTimer = setTimeout(() => {
    const model = editor.getModel();
    if (model && !model.isDisposed()) scanModelUnresolvedSymbols(monaco, model, workspacePathRef.current);
  }, 1000);
  const modelContentChangeDispose = editor.onDidChangeModelContent(triggerUnresolvedScan);
  const modelChangeDispose = editor.onDidChangeModel(triggerUnresolvedScan);
  window.addEventListener('lsp-status-update', triggerUnresolvedScan);

  const onLspPush = (e: Event) => {
    const pending = (window as any).__jetide_pending_suggest;
    const servers: Array<{ status: string }> = (e as CustomEvent).detail || [];
    if (pending && Date.now() - pending < 90_000 && servers.some((s) => s.status === 'running') && editor.hasTextFocus?.()) {
      (window as any).__jetide_pending_suggest = 0;
      editor.trigger('jetide', 'editor.action.triggerSuggest', {});
    }
  };
  window.addEventListener('lsp-status-push', onLspPush);

  return () => {
    window.removeEventListener('lsp-status-push', onLspPush);
    window.removeEventListener('lsp-status-update', triggerUnresolvedScan);
    window.removeEventListener('jetide:backend-up', forceFull);
    window.removeEventListener('lsp-status-push', onLspUp);
    clearTimeout(unresolvedScanTimer);
    clearTimeout(syncTimer);
    syncDispose.dispose();
    syncModelDispose.dispose();
    modelContentChangeDispose.dispose();
    modelChangeDispose.dispose();
  };
}
