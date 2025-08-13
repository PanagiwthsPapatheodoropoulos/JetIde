import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { getBootstrapStatus } from '../lspBootstrap/lspBootstrap';
import {
  HEAVY_LANGS,
  type LspCompletionItem,
  type LspCompletionResult,
  type LspHoverResult,
  type LspDefinitionResult,
  type LspSignatureResult,
} from './types';
import {
  serverMap,
  coldWaited,
  pendingBuffers,
  emitStatus,
} from './state';
import {
  langKeyOf,
  getServerKey,
  findProjectRoot,
  findEslintRoot,
  filePathToUri,
  uriToFilePath,
  languageIdForLang,
} from './registry';
import {
  sendRequest,
  sendNotification,
  cancelServerRequest,
  syncFile,
  mapLspKind,
  remapSemanticTokens,
} from './jsonRpc';
import { buildOtherInitOptions } from './configBuilders';
import { getOrSpawnServer, getServerWithin } from './lifecycle';

const JS_TS_LANGS = new Set(['typescript', 'javascript', 'typescriptreact', 'javascriptreact']);

/** Text the server already holds for a file (set by /api/lsp/sync). */
export function cachedDocText(language: string, filePath: string, workspacePath: string): string | undefined {
  const root = findProjectRoot(filePath, workspacePath, language);
  return serverMap.get(getServerKey(language, root))?.docs.get(filePathToUri(filePath))?.text;
}

export function cancelDocumentCompletion(language: string, filePath: string, workspacePath: string): void {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const key = getServerKey(language, root);
    const state = serverMap.get(key);
    if (state && state.activeCompletionRequests) {
      const uri = filePathToUri(filePath);
      const prevReqId = state.activeCompletionRequests.get(uri);
      if (typeof prevReqId === 'number') {
        cancelServerRequest(state, prevReqId);
        state.activeCompletionRequests.delete(uri);
      }
    }
  } catch {}
}

/** A setting changed outside the editor (e.g. a database connection was added): push fresh settings to running servers. */
export async function refreshServerSettings(languages: string[]): Promise<void> {
  const wanted = new Set(languages.map(langKeyOf));
  for (const state of serverMap.values()) {
    if (!state.initialized || !wanted.has(langKeyOf(state.language))) continue;
    try {
      const s = await buildOtherInitOptions(state.language, state.workspacePath, {});
      if (!s) continue;
      state.settings = s;
      sendNotification(state, 'workspace/didChangeConfiguration', { settings: s });
    } catch {}
  }
}

/** Returns true only when the server really holds this text. */
export async function syncDocument(
  language: string,
  filePath: string,
  code: string,
  workspacePath: string
): Promise<boolean> {
  try {
    if (JS_TS_LANGS.has(language.toLowerCase())) {
      void (async () => {
        try {
          const eslintRoot = findEslintRoot(filePath, workspacePath);
          if (!eslintRoot) return;
          const uri = filePathToUri(filePath);
          const langId = languageIdForLang(language, filePath);
          const existing = serverMap.get(getServerKey('eslint', eslintRoot));
          if (existing?.initialized) {
            syncFile(existing, uri, langId, code);
          } else {
            const s = await getOrSpawnServer('eslint', eslintRoot);
            if (s?.initialized) syncFile(s, uri, langId, code);
          }
        } catch {}
      })();
    }
    const root = findProjectRoot(filePath, workspacePath, language);
    const uri = filePathToUri(filePath);
    const existing = serverMap.get(getServerKey(language, root));
    if (existing?.initialized) {
      pendingBuffers.delete(uri);
      syncFile(existing, uri, languageIdForLang(language, filePath), code);
      return true;
    }
    pendingBuffers.set(uri, code);
    if (pendingBuffers.size > 200) pendingBuffers.delete(pendingBuffers.keys().next().value as string);
    void getOrSpawnServer(language, root).then((s) => {
      const latest = pendingBuffers.get(uri);
      if (!s?.initialized || latest === undefined) return;
      pendingBuffers.delete(uri);
      const d = s.docs.get(uri);
      if (!d || d.fromDisk) syncFile(s, uri, languageIdForLang(language, filePath), latest);   // disk copy from warm-up must not win over the editor
    }).catch(() => {});
    return false;
  } catch { return false; }
}

function linePrefixAt(code: string, line0: number, col0: number): string {
  let start = 0;
  for (let i = 0; i < line0; i++) { const nl = code.indexOf('\n', start); if (nl < 0) return ''; start = nl + 1; }
  let end = code.indexOf('\n', start);
  if (end < 0) end = code.length;
  return code.slice(start, Math.min(end, start + col0)).replace(/\r$/, '');
}

export async function lspCompletion(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspCompletionResult> {
  const empty: LspCompletionResult = { success: false, completions: [] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const key = getServerKey(language, root);
    let state = serverMap.get(key);
    if (!state || !state.initialized) {
      const tool = langKeyOf(language) === 'typescript' ? 'ts' : langKeyOf(language);
      // downloading (minutes): don't stall typing, boot in background
      if (getBootstrapStatus(tool) === 'installing') {
        void getOrSpawnServer(language, root);
        return empty;
      }
      // Already did one cold wait: if the server is now spawning or initialized, re-check state
      // instead of immediately returning empty — this prevents falling through to the local engine
      // (which leaks annotation completions) once the server finishes booting.
      if (coldWaited.has(key)) {
        const fresh = serverMap.get(key);
        if (fresh?.initialized) {
          state = fresh;        // server booted since the first wait — use it below
        } else {
          void getOrSpawnServer(language, root);  // keep the boot going
          return empty;
        }
      } else {
        coldWaited.add(key);
        const booted = await getServerWithin(language, root, HEAVY_LANGS.has(langKeyOf(language)) ? 2500 : 9000);
        if (!booted || !booted.initialized) return empty;
        state = booted;
      }
    }
    const stillImporting = !state.ready;         // JDT.LS answers while importing; just don't wait long

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    // Fast completion: return LSP results immediately without upfront resolve latency
    const linePrefix = linePrefixAt(code, lspLine, lspChar);
    const isMemberAccess = /(?:\.|::)[\w$]*$/.test(linePrefix);   // x.  x.fo  Foo::  Foo::ba
    const lastCh = linePrefix.slice(-1);
    // only characters THIS server registered as triggers are sent as triggers; everything else is a plain "invoked" request
    const serverTriggers: string[] = state.capabilities?.completionProvider?.triggerCharacters ?? ['.'];
    const context: any = lastCh && serverTriggers.includes(lastCh)
      ? { triggerKind: 2, triggerCharacter: lastCh }
      : { triggerKind: 1 };

    // Cancel previous in-flight completion for this document so the language server never backlogs
    if (!state.activeCompletionRequests) state.activeCompletionRequests = new Map();
    const prevReqId = state.activeCompletionRequests.get(uri);
    if (typeof prevReqId === 'number') {
      cancelServerRequest(state, prevReqId);
      state.activeCompletionRequests.delete(uri);
    }

    const reqOut = { id: 0 };
    const COMPLETION_TIMEOUT_MS = stillImporting ? 3500 : isMemberAccess ? 6000 : 4000;
    const reqPromise = sendRequest(state, 'textDocument/completion', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
      context,
    }, COMPLETION_TIMEOUT_MS, reqOut);

    state.activeCompletionRequests.set(uri, reqOut.id);

    const result = await reqPromise;       // sendRequest owns the (adaptive) timeout

    if (state.activeCompletionRequests.get(uri) === reqOut.id) {
      state.activeCompletionRequests.delete(uri);
    }

    if (!result) {
      // slow / cancelled / errored: never let Monaco cache this as "no completions"
      return { success: true, completions: [], isIncomplete: true };
    }
    const items: any[] = Array.isArray(result) ? result : (result.items ?? []);

    // Items whose edit is not on the cursor line are rejected by Monaco: drop them here.
    // Postfix templates (cast/for/nnull/sysout...) rewrite the whole receiver expression, so after a bare "."
    // they only bury the real members. They appear once the user types a name that matches them.
    const memberPrefix = /(?:\.|::)([\w$]*)$/.exec(linePrefix)?.[1];
    const wordStart = lspChar - (memberPrefix?.length ?? 0);
    const sameLine = (r: any) => !r || (r.start?.line === lspLine && r.end?.line === lspLine);
    const usable = items.filter((item: any) => {
      const te = item?.textEdit;
      const range = te?.range ?? te?.replace ?? te?.insert;
      if (item?.kind === 15 && memberPrefix === '' && range && range.start?.character < wordStart) return false;
      if (!te) return true;
      return te.range ? sameLine(te.range) : sameLine(te.insert) && sameLine(te.replace);
    });

    // C/C++ Pointer Dot-to-Arrow auto-correction (person. -> person->name):
    // If typing dot after a pointer produces no completions, query clangd with `->`.
    // When accepted, it converts the `.` to `->` automatically.
    if (usable.length === 0 && (language === 'cpp' || language === 'c')) {
      const dotMatch = /([A-Za-z0-9_)>\]]+)\.([A-Za-z0-9_]*)$/.exec(linePrefix);
      if (dotMatch) {
        const dotChar = lspChar - dotMatch[2].length - 1;
        const lines = code.split('\n');
        let offset = 0;
        for (let i = 0; i < lspLine && i < lines.length; i++) offset += lines[i].length + 1;
        const dotOffset = offset + dotChar;
        if (code.charAt(dotOffset) === '.') {
          const arrowCode = code.slice(0, dotOffset) + '->' + code.slice(dotOffset + 1);
          syncFile(state, uri, languageIdForLang(language, filePath), arrowCode);
          try {
            const arrowResult = await sendRequest(state, 'textDocument/completion', {
              textDocument: { uri },
              position: { line: lspLine, character: lspChar + 1 },
              context: { triggerKind: 2, triggerCharacter: '>' },
            }, 2500);
            const arrowItems: any[] = Array.isArray(arrowResult) ? arrowResult : (arrowResult?.items ?? []);
            if (arrowItems.length > 0) {
              const arrowUsable = arrowItems.filter((item: any) => {
                const te = item?.textEdit;
                if (!te) return true;
                return te.range ? sameLine(te.range) : sameLine(te.insert) && sameLine(te.replace);
              });
              syncFile(state, uri, languageIdForLang(language, filePath), code);
              return {
                success: true,
                completions: arrowUsable.map((item: any) => {
                  const rawItem = { ...item };
                  const memberName = rawItem.insertText || (typeof rawItem.label === 'string' ? rawItem.label : rawItem.label?.label) || '';
                  rawItem.textEdit = {
                    range: {
                      start: { line: lspLine, character: dotChar },
                      end: { line: lspLine, character: lspChar },
                    },
                    newText: `->${memberName}`,
                  };
                  return {
                    label: item.label ?? '',
                    kind: mapLspKind(item.kind ?? 1),
                    detail: item.detail ? `${item.detail} (via ->)` : '(via ->)',
                    sortText: item.sortText,
                    rawItem,
                  };
                }),
                isIncomplete: false,
              };
            }
          } catch {}
          syncFile(state, uri, languageIdForLang(language, filePath), code);
        }
      }
    }

    // Slim payload: the client builds everything from rawItem (the old copies tripled the response size).
    // Snippets / postfix templates (sysout, nnull, var...) always sort after real members, like IntelliJ.
    const completions: LspCompletionItem[] = usable.map((item: any) => ({
      label: item.label ?? '',
      kind: mapLspKind(item.kind ?? 1),
      detail: item.detail,
      sortText: item.kind === 15 ? `~${item.sortText ?? item.label ?? ''}` : item.sortText,
      rawItem: item,
    }));

    // The server just gave real proposals and reports no running import: it IS ready, whatever the status notifications said.
    if (!state.ready && completions.length > 0 && state.progressTokens.size === 0 && Date.now() - state.spawnedAt > 8000) {
      state.ready = true;
      state.progress = undefined;
      emitStatus();
    }
    // An empty answer while the project is still loading/importing must not be cached by Monaco: ask it to re-query as the user types.
    const warming = completions.length === 0 && (stillImporting || Date.now() - state.spawnedAt < 20000);
    return { success: true, completions, isIncomplete: warming || (!Array.isArray(result) && !!result.isIncomplete) };
  } catch (e) {
    console.error(`[lspCompletion] Error for ${language}:`, e);
    return empty;
  }
}

export async function lspSemanticTokens(
  language: string, filePath: string, code: string, workspacePath: string
): Promise<{ success: boolean; data: number[] }> {
  const empty = { success: false, data: [] as number[] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state?.semanticLegend) return empty;
    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);
    const r = await sendRequest(state, 'textDocument/semanticTokens/full', { textDocument: { uri } }, 6000);
    if (!r || !Array.isArray(r.data)) return empty;
    return { success: true, data: remapSemanticTokens(r.data, state.semanticLegend) };
  } catch { return empty; }
}

export async function lspResolveItem(
  language: string,
  filePath: string,
  workspacePath: string,
  item: any
): Promise<any> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 2000);
    if (!state || !item) return item;
    const raw = item.rawItem || item;
    const resolved = await Promise.race([
      sendRequest(state, 'completionItem/resolve', raw),
      new Promise((r) => setTimeout(() => r(null), 2500)),
    ]);
    return resolved || item;
  } catch {
    return item;
  }
}

export async function lspHover(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspHoverResult> {
  const notFound: LspHoverResult = { found: false };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state) return notFound;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    const result = await sendRequest(state, 'textDocument/hover', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
    }, 2500) as any;

    if (!result || !result.contents) return notFound;

    const toMd = (c: any): string => {
      if (!c) return '';
      if (typeof c === 'string') return c;
      if (Array.isArray(c)) return c.map(toMd).filter(Boolean).join('\n\n');
      if (c.language) return '```' + c.language + '\n' + c.value + '\n```';     // MarkedString
      return c.value ?? '';
    };
    const markdown = toMd(result.contents).trim();
    if (!markdown) return notFound;
    return { found: true, markdown };
  } catch {
    return notFound;
  }
}

export async function lspDefinition(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspDefinitionResult> {
  const notFound: LspDefinitionResult = { found: false };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 5000);
    if (!state) return notFound;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    const result = await sendRequest(state, 'textDocument/definition', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
    });

    if (!result) return notFound;
    const location: any = Array.isArray(result) ? result[0] : result;
    if (!location) return notFound;

    const targetUri: string = location.targetUri ?? location.uri ?? '';
    const range = location.targetRange ?? location.targetSelectionRange ?? location.range;
    if (!targetUri || !range) return notFound;

    if (targetUri.startsWith('jdt://')) {
      try {
        const classContents = await sendRequest(state, 'java/classFileContents', { uri: targetUri });
        if (classContents && typeof classContents === 'string') {
          // jdt://contents/<jar>/<package>/<Class>.class?=...
          const segs = targetUri.replace(/^jdt:\/\/contents\//, '').split('?')[0].split('/').map(decodeURIComponent);
          const rawClassName = (segs.pop() || 'DecompiledClass').replace(/\.class$/i, '');
          const pkg = segs.pop() || 'default-package';
          const jar = segs.pop() || 'jdk';
          const safe = (s: string) => s.replace(/[<>:"|?*\\/]/g, '_').replace(/^\.+$/, '_');
          const outDir = path.join(workspacePath || os.tmpdir(), '.jetide', 'libraries', 'decompiled', safe(jar), safe(pkg));
          const libRoot = path.join(workspacePath || os.tmpdir(), '.jetide', 'libraries');
          if (path.relative(libRoot, outDir).startsWith('..')) return notFound;
          fs.mkdirSync(outDir, { recursive: true });
          const decompiledPath = path.join(outDir, `${safe(rawClassName)}.java`);
          fs.writeFileSync(decompiledPath, classContents, 'utf-8');
          return {
            found: true,
            filePath: decompiledPath,
            line: (range.start?.line ?? 0) + 1,
            column: (range.start?.character ?? 0) + 1,
          };
        }
      } catch (err) {
        console.error('[lspManager] java/classFileContents error:', err);
      }
    }

    return {
      found: true,
      filePath: uriToFilePath(targetUri),
      line: (range.start?.line ?? 0) + 1,
      column: (range.start?.character ?? 0) + 1,
    };
  } catch {
    return notFound;
  }
}

export async function lspSignature(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspSignatureResult> {
  const notFound: LspSignatureResult = { found: false, signatures: [], activeSignature: 0, activeParameter: 0 };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state) return notFound;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    const result = await sendRequest(state, 'textDocument/signatureHelp', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
    });

    if (!result || !result.signatures || result.signatures.length === 0) return notFound;

    const signatures = result.signatures.map((sig: any) => ({
      label: sig.label ?? '',
      documentation: typeof sig.documentation === 'string'
        ? sig.documentation
        : sig.documentation?.value,
      parameters: (sig.parameters ?? []).map((p: any) => ({
        label: Array.isArray(p.label)
          ? [p.label[0] as number, p.label[1] as number]
          : String(p.label ?? ''),
        documentation: typeof p.documentation === 'string'
          ? p.documentation
          : p.documentation?.value,
      })),
    }));

    const activeSigIdx = Math.max(0, Math.min(signatures.length - 1, result.activeSignature ?? 0));
    const activeSigObj = result.signatures[activeSigIdx];
    const activeParam = result.activeParameter !== undefined && result.activeParameter !== null
      ? result.activeParameter
      : (activeSigObj?.activeParameter !== undefined && activeSigObj?.activeParameter !== null ? activeSigObj.activeParameter : 0);

    return {
      found: true,
      signatures,
      activeSignature: activeSigIdx,
      activeParameter: activeParam ?? 0,
    };
  } catch {
    return notFound;
  }
}
