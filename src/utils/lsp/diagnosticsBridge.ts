import type * as Monaco from 'monaco-editor';
import { backoff, whenVisible } from '../backoff';
import { notifyDiagnosticsChanged } from '../diagnostics';
import { BoundedMap, getGlobalWorkspacePath } from './shared';
import { modelUnresolvedMap } from './imports';

let diagInstalled = false;
/** Case/separator-insensitive on Windows, exact elsewhere. No fuzzy endsWith matching. */
const normFs = (p: string): string => {
  const s = (p || '').replace(/\\/g, '/').replace(/^file:\/+/i, '').replace(/^\/(?=[a-zA-Z]:)/, '');
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
};
const lastDiagnostics = new BoundedMap<string, any[]>(2000);
const lastDiagnosticFiles = new BoundedMap<string, string>(2000);   // normalised key -> real path (keeps the original casing)
let diagMonaco: typeof Monaco | null = null;
let diagSocket: WebSocket | null = null;
let diagScope = '';                                                 // normalised folder of the open project ('' = accept everything)
let diagWorkspacePath = '';                                         // real path sent to the backend so replay is scoped server-side
const inDiagScope = (key: string): boolean => !diagScope || key === diagScope || key.startsWith(diagScope + '/');
/** Files opened from outside the project (Ctrl+O, scratch files) still deserve their squiggles. */
const hasOpenModel = (monaco: typeof Monaco, key: string): boolean =>
  monaco.editor.getModels().some((m) => m.uri.scheme === 'file' && normFs(m.uri.fsPath || m.uri.path) === key);

let diagNotifyTimer: any = null;
const notifyDiagnosticsLater = () => {                              // a JDT.LS import sends thousands of messages: one UI refresh per 300 ms
  if (!diagNotifyTimer) diagNotifyTimer = setTimeout(() => { diagNotifyTimer = null; notifyDiagnosticsChanged(); }, 300);
};

/** Called when the project changes: forgets every diagnostic, clears editor markers, reconnects so the server replays only the new project's. */
export function resetLspDiagnostics(workspacePath: string): void {
  diagScope = workspacePath ? normFs(workspacePath).replace(/\/+$/, '') : '';
  diagWorkspacePath = workspacePath || '';
  lastDiagnostics.clear();
  lastDiagnosticFiles.clear();
  if (diagMonaco) {
    for (const m of diagMonaco.editor.getModels()) {
      // models of the project we just left keep their markers alive: dispose them instead of clearing one owner
      if (m.uri.scheme === 'file' && (!diagScope || !inDiagScope(normFs(m.uri.fsPath || m.uri.path)))) {
        modelUnresolvedMap.delete(m.uri.toString());
        m.dispose();
        continue;
      }
      diagMonaco.editor.setModelMarkers(m, 'lsp', []);
      diagMonaco.editor.setModelMarkers(m, 'jetide-unresolved', []);
    }
  }
  notifyDiagnosticsLater();
  try { diagSocket?.close(); } catch {}          // onclose reconnects (with backoff)
}

/** Everything the language servers reported so far (also for files that are not open). */
export function getCachedLspDiagnostics(): Array<{ filePath: string; diagnostics: any[] }> {
  const out: Array<{ filePath: string; diagnostics: any[] }> = [];
  for (const [k, d] of lastDiagnostics) if (d.length) out.push({ filePath: lastDiagnosticFiles.get(k) ?? k, diagnostics: d });
  return out;
}

function applyCached(monaco: typeof Monaco, model: Monaco.editor.ITextModel) {
  const diags = lastDiagnostics.get(normFs(model.uri.fsPath || model.uri.path));
  if (!diags) return;
  const markers: Monaco.editor.IMarkerData[] = diags.map((d: any) => ({
    severity: d.severity === 2 ? monaco.MarkerSeverity.Warning
            : d.severity === 3 ? monaco.MarkerSeverity.Info
            : d.severity === 4 ? monaco.MarkerSeverity.Hint
            : monaco.MarkerSeverity.Error,
    message: d.message,
    startLineNumber: (d.range?.start?.line ?? 0) + 1,
    startColumn: (d.range?.start?.character ?? 0) + 1,
    endLineNumber: (d.range?.end?.line ?? 0) + 1,
    endColumn: (d.range?.end?.character ?? 0) + 1,
    source: d.source || 'LSP',
  }));
  monaco.editor.setModelMarkers(model, 'lsp', markers);
}

export function setupLspDiagnosticsListener(monaco: typeof Monaco): () => void {
  // beforeMount runs on every editor mount, and the editor is keyed by tab id, so
  // without this guard each tab switch would open another WebSocket that never closes.
  if (diagInstalled) return () => {};
  diagInstalled = true;
  diagMonaco = monaco;
  monaco.editor.onDidCreateModel((m) => applyCached(monaco, m));   // re-apply after tab switches / reopen

  let ws: WebSocket | null = null;
  let retryTimer: any = null;
  let disposed = false;
  let attempt = 0;

  const connect = async () => {
    if (disposed) return;
    await whenVisible();
    if (disposed) return;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = window.location.host || `127.0.0.1:${(import.meta as any).env?.VITE_JETIDE_PORT || 5174}`;
      const wsPath = diagWorkspacePath || getGlobalWorkspacePath() || '';
      const qs = wsPath ? `?workspacePath=${encodeURIComponent(wsPath)}` : '';
      ws = new WebSocket(`${protocol}//${host}/ws/lsp-diagnostics${qs}`);
      diagSocket = ws;
      ws.onopen = () => { attempt = 0; };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.type === 'lsp-status') {
            // push first: listeners adopt it and skip the redundant HTTP poll that 'lsp-status-update' used to trigger
            window.dispatchEvent(new CustomEvent('lsp-status-push', { detail: data.servers || [] }));
            window.dispatchEvent(new CustomEvent('lsp-status-update'));
            return;
          }
          if (data.type === 'fs-change') { window.dispatchEvent(new CustomEvent('jetide:fs-change', { detail: data })); return; }
          if (data.type === 'git-prompt') { window.dispatchEvent(new CustomEvent('jetide:git-prompt', { detail: data })); return; }
          if (data.type === 'git-progress') { window.dispatchEvent(new CustomEvent('jetide:git-progress', { detail: data })); return; }
          if (data.type === 'notice') { window.dispatchEvent(new CustomEvent('jetide:notice', { detail: data })); return; }

          if (data.type === 'diagnostics' && data.filePath) {
            const key = normFs(data.filePath);
            if (!inDiagScope(key) && !hasOpenModel(monaco, key)) return;   // belongs to another project
            const filtered = (data.diagnostics || []).filter((d: any) => !/early construction context|Flexible Constructor Bodies/i.test(String(d?.message || '')));
            lastDiagnostics.set(key, filtered);
            lastDiagnosticFiles.set(key, data.filePath);
            for (const model of monaco.editor.getModels()) {
              if (normFs(model.uri.fsPath || model.uri.path) === key) applyCached(monaco, model);
            }
            notifyDiagnosticsLater();
          }
        } catch {}
      };

      ws.onclose = () => { if (!disposed) retryTimer = setTimeout(connect, backoff(attempt++)); };
      ws.onerror = () => { ws?.close(); };
    } catch {
      retryTimer = setTimeout(connect, backoff(attempt++));
    }
  };

  connect();

  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (ws) ws.close();
  };
}
