import * as path from 'path';
import type { LspDiagnostic, ServerState } from './types';
import {
  fileDiagnostics,
  fileServerDiags,
  diagnosticPaths,
  diagnosticsListeners,
} from './state';
import { fsKey, filePathToUri, uriToFilePath } from './registry';

export function handlePublishDiagnostics(state: ServerState, params: any): void {
  const fp = uriToFilePath(params.uri);
  if (/[\\/](?:\.jetide|node_modules|site-packages)[\\/]/.test(fp)) return;   // read-only library sources never produce Problems
  let diags = params.diagnostics || [];
  // Lombok-generated constructors / mismatched ECJ builds trip a bogus
  // "early construction context" / "Flexible Constructor Bodies" error on Java files (preview feature for Java 25+).
  // Strip this bogus diagnostic universally so it never pollutes the Problems panel.
  diags = diags.filter((d: any) => !/early construction context|Flexible Constructor Bodies/i.test(String(d.message || '')));
  if (state.language === 'eslint') {
    for (const d of diags) {
      if (!d.source) d.source = 'eslint';
    }
  }
  const k = fsKey(fp);
  let perServer = fileServerDiags.get(k);
  if (!perServer) {
    perServer = new Map();
    fileServerDiags.set(k, perServer);
  }
  perServer.set(state.language, diags);
  const merged: LspDiagnostic[] = [];
  for (const list of perServer.values()) merged.push(...list);
  fileDiagnostics.set(k, merged);
  diagnosticPaths.set(k, fp);
  diagnosticsListeners.forEach((l) => { try { l(params.uri, fp, merged); } catch {} });
}

export function getFileDiagnostics(filePath: string): LspDiagnostic[] {
  return fileDiagnostics.get(fsKey(filePath)) || [];
}

/** Snapshot of every cached diagnostics set, so a newly-connected client can replay them. */
export function getCachedDiagnosticsSnapshot(): Array<{ uri: string; filePath: string; diagnostics: LspDiagnostic[] }> {
  const out: Array<{ uri: string; filePath: string; diagnostics: LspDiagnostic[] }> = [];
  for (const [key, diagnostics] of fileDiagnostics) {
    const real = diagnosticPaths.get(key) ?? key;
    out.push({ uri: filePathToUri(real), filePath: real, diagnostics });
  }
  return out;
}

export function onDiagnosticsChange(
  listener: (uri: string, filePath: string, diagnostics: LspDiagnostic[]) => void
): () => void {
  diagnosticsListeners.push(listener);
  return () => {
    const idx = diagnosticsListeners.indexOf(listener);
    if (idx !== -1) diagnosticsListeners.splice(idx, 1);
  };
}

/** Problems of a project that is no longer open must not survive in the cache (they used to be replayed to every new client). */
export function purgeDiagnosticsOutside(keep: string[]): void {
  const roots = keep.map(fsKey);
  for (const k of [...fileDiagnostics.keys()]) {
    if (roots.some((r) => k === r || k.startsWith(r + path.sep))) continue;
    fileDiagnostics.delete(k);
    fileServerDiags.delete(k);
    const real = diagnosticPaths.get(k) ?? k;
    diagnosticPaths.delete(k);
    diagnosticsListeners.forEach((l) => { try { l(filePathToUri(real), real, []); } catch {} });   // tells connected windows to clear it
  }
}
