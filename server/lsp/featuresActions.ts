import * as path from 'path';
import * as fs from 'fs';
import {
  LSP_SYMBOL_KINDS,
  GENERIC_LSP_METHODS,
  METHOD_CAPABILITY,
  LspUnsupportedError,
  type ServerState,
  type LspCompletionItem,
  type LspCompletionResult,
  type LspCodeActionResult,
  type LspFormatResult,
  type LspDocSymbol,
  type LspWorkspaceSymbolItem,
} from './types';
import { serverMap, fileDiagnostics } from './state';
import {
  langKeyOf,
  getServerKey,
  findProjectRoot,
  findTailwindRoot,
  canonicalFsPath,
  filePathToUri,
  uriToFilePath,
  fsKey,
  isInside,
  languageIdForLang,
} from './registry';
import { sendRequest, syncFile, workspaceEditToChanges } from './jsonRpc';
import { getServerWithin } from './lifecycle';

/** Runs a server command and returns the edits it produced (via applyEdit or as its result). */
async function runCommandForEdit(state: ServerState, cmd: any): Promise<Record<string, any[]> | undefined> {
  if (!cmd?.command) return undefined;
  const sink: Array<Record<string, any[]>> = [];
  state.editSink = sink;
  try {
    let r: any;
    if (cmd.command === 'java.action.applyRefactoringCommand' && Array.isArray(cmd.arguments)) {
      // JDT.LS offers extract / inline / convert refactorings as a CLIENT command: the client has to request the edit itself
      const rr = await sendRequest(state, 'java/getRefactorEdit', {
        command: cmd.arguments[0], context: cmd.arguments[1], options: { tabSize: 4, insertSpaces: true },
      }, 20000);
      if (rr?.errorMessage) console.warn('[lsp] refactoring refused:', rr.errorMessage);
      r = rr?.edit;
    } else {
      r = await sendRequest(state, 'workspace/executeCommand', { command: cmd.command, arguments: cmd.arguments ?? [] }, 15000);
    }
    const direct = r && (r.changes || r.documentChanges) ? workspaceEditToChanges(r) : undefined;
    if (direct) sink.push(direct);
  } finally { state.editSink = undefined; }
  if (!sink.length) return undefined;
  const merged: Record<string, any[]> = {};
  for (const c of sink) for (const [u, e] of Object.entries(c)) (merged[u] ||= []).push(...e);
  return merged;
}

export async function lspCodeAction(
  language: string,
  filePath: string,
  code: string,
  range: { startLine: number; startCol: number; endLine: number; endCol: number },
  workspacePath: string,
  only?: string[]
): Promise<LspCodeActionResult> {
  const empty: LspCodeActionResult = { success: false, actions: [] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, only ? 8000 : 1500);
    const eager = !!only?.length && only.every((k) => k.startsWith('source'));       // organize imports & co: resolve + run now
    const wantsDiag = !only?.length || only.some((k) => k.startsWith('quickfix'));   // refactor requests carry no diagnostics
    if (!state) return empty;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspRange = {
      start: { line: Math.max(0, range.startLine - 1), character: Math.max(0, range.startCol - 1) },
      end: { line: Math.max(0, range.endLine - 1), character: Math.max(0, range.endCol - 1) },
    };

    // Lightbulb menus are interactive (3s cap); an explicit source action (organize imports) may take longer.
    const result = await sendRequest(state, 'textDocument/codeAction', {
      textDocument: { uri },
      range: lspRange,
      context: {
        diagnostics: !wantsDiag
          ? []
          : (fileDiagnostics.get(fsKey(filePath)) || []).filter(
              (d) => d.range.start.line <= lspRange.end.line && d.range.end.line >= lspRange.start.line
            ),
        ...(only ? { only } : {}),
      },
    }, only ? 15000 : 3000);

    if (!result || !Array.isArray(result)) return empty;

    const editOf = (act: any) =>
      act.edit ??
      (/apply\.workspaceEdit$/.test(act.command?.command || '') ? act.command.arguments?.[0] : undefined);

    const actions = await Promise.all(result.map(async (act: any) => {
      let full = act;
      let edit = editOf(full);
      let deferred: any;
      if (!edit && act.data !== undefined) {
        if (eager) {                                         // explicit source action (organize imports): resolve now
          const r = await sendRequest(state, 'codeAction/resolve', act, 5000);
          if (r) { full = r; edit = editOf(r); }
        } else deferred = act;                               // lightbulb menu: resolve only when the user picks it
      }
      let changes = edit ? workspaceEditToChanges(edit) : undefined;
      const cmd = typeof full.command === 'string' ? { command: full.command, arguments: full.arguments } : full.command;
      if (!changes && cmd?.command) {
        if (eager) changes = await runCommandForEdit(state, cmd);   // explicit source action (organize imports): run now
        else deferred = deferred ?? full;                          // lightbulb menu: run only when the user picks it
      }
      return {
        title: full.title ?? '',
        kind: full.kind,
        isPreferred: full.isPreferred,
        edit: changes ? { changes } : undefined,
        raw: deferred,
      };
    }));
    return { success: true, actions: actions.filter((a) => a.title && (a.edit || a.raw)) };   // no more silent no-op entries
  } catch {
    return empty;
  }
}

export async function lspCodeActionResolve(
  language: string, filePath: string, workspacePath: string, raw: any
): Promise<{ success: boolean; changes?: Record<string, any[]> }> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 3000);
    if (!state || !raw) return { success: false };
    const r = raw.data !== undefined && !raw.edit ? await sendRequest(state, 'codeAction/resolve', raw, 8000) : raw;
    const full = r || raw;
    const edit = full.edit ?? (/apply\.workspaceEdit$/.test(full.command?.command || '') ? full.command.arguments?.[0] : undefined);
    let changes = workspaceEditToChanges(edit);
    if (!changes) {
      const cmd = typeof full.command === 'string' ? { command: full.command, arguments: full.arguments } : full.command;
      changes = await runCommandForEdit(state, cmd);
    }
    return { success: !!changes, changes };
  } catch { return { success: false }; }
}

export async function lspFormat(
  language: string,
  filePath: string,
  code: string,
  workspacePath: string,
  options: { tabSize?: number; insertSpaces?: boolean } = {},
  range?: { startLine: number; startCol: number; endLine: number; endCol: number }
): Promise<LspFormatResult> {
  const empty: LspFormatResult = { success: false, edits: [] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 8000);
    if (!state) return empty;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const fmtOptions = { tabSize: options.tabSize ?? 2, insertSpaces: options.insertSpaces ?? true };
    const result = range
      ? await sendRequest(state, 'textDocument/rangeFormatting', {
          textDocument: { uri },
          range: {
            start: { line: Math.max(0, range.startLine - 1), character: Math.max(0, range.startCol - 1) },
            end: { line: Math.max(0, range.endLine - 1), character: Math.max(0, range.endCol - 1) },
          },
          options: fmtOptions,
        })
      : await sendRequest(state, 'textDocument/formatting', { textDocument: { uri }, options: fmtOptions });

    if (!result || !Array.isArray(result)) return empty;

    const edits = result.map((e: any) => ({
      range: {
        start: { line: (e.range?.start?.line ?? 0) + 1, character: (e.range?.start?.character ?? 0) + 1 },
        end: { line: (e.range?.end?.line ?? 0) + 1, character: (e.range?.end?.character ?? 0) + 1 },
      },
      newText: e.newText ?? '',
    }));

    return { success: true, edits };
  } catch {
    return empty;
  }
}

export async function lspRename(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  newName: string,
  workspacePath: string
): Promise<{ success: boolean; changes?: Record<string, any[]> }> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 15000);
    if (!state) return { success: false };

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const result = await sendRequest(state, 'textDocument/rename', {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
      newName,
    });

    if (!result) return { success: false };
    const changes = workspaceEditToChanges(result);
    return { success: !!changes, changes };
  } catch {
    return { success: false };
  }
}

export async function lspReferences(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<{ success: boolean; references: Array<{ filePath: string; line: number; column: number }> }> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 10000);
    if (!state) return { success: false, references: [] };

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const result = await sendRequest(state, 'textDocument/references', {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
      context: { includeDeclaration: true },
    });

    if (!result || !Array.isArray(result)) return { success: false, references: [] };

    const references = result.map((loc: any) => ({
      filePath: uriToFilePath(loc.uri),
      line: (loc.range?.start?.line ?? 0) + 1,
      column: (loc.range?.start?.character ?? 0) + 1,
    }));

    return { success: true, references };
  } catch {
    return { success: false, references: [] };
  }
}

/** clangd's textDocument/switchSourceHeader: takes the TextDocumentIdentifier directly and answers with a URI string. */
export async function lspSwitchSourceHeader(filePath: string, workspacePath: string, code?: string): Promise<string | null> {
  const root = findProjectRoot(filePath, workspacePath, 'cpp');
  const state = await getServerWithin('cpp', root, 4000);
  if (!state?.initialized || state.brokenMethods?.has('textDocument/switchSourceHeader')) return null;
  const uri = filePathToUri(filePath);
  if (typeof code === 'string') syncFile(state, uri, languageIdForLang('cpp', filePath), code);
  const r = await sendRequest(state, 'textDocument/switchSourceHeader', { uri }, 4000);
  return typeof r === 'string' && r ? uriToFilePath(r) : null;
}

/**
 * Dynamic Tailwind CSS class completions powered by the REAL
 * tailwindcss-language-server. The server discovers the project's
 * tailwind.config.js, plugins, custom theme extensions, variants and content
 * globs by itself — nothing is hardcoded here. Falls back gracefully (empty)
 * when the server isn't available so the caller can use a static fallback.
 */
export async function lspTailwindCompletions(
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string,
  languageId: string
): Promise<LspCompletionResult> {
  const empty: LspCompletionResult = { success: false, completions: [] };
  try {
    const root = findTailwindRoot(filePath, workspacePath);
    const state = await getServerWithin('tailwindcss', root, 1500);
    if (!state || !state.initialized) return empty;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageId || 'html', code);

    const result = await sendRequest(state, 'textDocument/completion', {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
    }, 3000);

    const items: any[] = Array.isArray(result) ? result : (result?.items ?? []);
    if (!items.length) return empty;

    const completions = items
      .filter((item) => typeof item.label === 'string')
      .map((item: any) => {
        const doc = typeof item.documentation === 'string'
          ? item.documentation
          : item.documentation?.value;
        return {
          label: item.label,
          kind: 19, // Monaco Color
          detail: item.detail || 'tailwindcss',
          documentation: doc,
          insertText: item.insertText || item.label,
          sortText: item.sortText,
          rawItem: item,
        } as LspCompletionItem;
      });
    return { success: true, completions };
  } catch (e) {
    console.error('[lspTailwindCompletions] Error:', e);
    return empty;
  }
}

/** Tailwind colour swatches from the real tailwindcss-language-server (reads the project's own config/theme). */
export async function lspTailwindColors(
  filePath: string, code: string, workspacePath: string, languageId: string
): Promise<any[]> {
  try {
    const root = findTailwindRoot(filePath, workspacePath);
    const state = await getServerWithin('tailwindcss', root, 2500);
    if (!state?.initialized) return [];
    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageId || 'html', code);
    const r = await sendRequest(state, 'textDocument/documentColor', { textDocument: { uri } }, 4000);
    return Array.isArray(r) ? r.filter((c: any) => c?.range && c?.color) : [];
  } catch { return []; }
}

/** completionProvider.triggerCharacters as advertised by every running server, keyed by canonical language. */
export function lspTriggerCharacters(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of serverMap.values()) {
    if (!s.initialized) continue;
    const t = s.capabilities?.completionProvider?.triggerCharacters;
    if (!Array.isArray(t)) continue;
    const k = langKeyOf(s.language);
    out[k] = [...new Set([...(out[k] ?? []), ...t.filter((c: unknown): c is string => typeof c === 'string' && c.length === 1)])];
  }
  return out;
}

/** Edits (usually import path fixes) the language servers want applied before a file / folder is renamed. */
export async function lspWillRenameFiles(oldPath: string, newPath: string): Promise<Record<string, any[]> | undefined> {
  const files = [{ oldUri: filePathToUri(oldPath), newUri: filePathToUri(newPath) }];
  const merged: Record<string, any[]> = {};
  const targets = [...serverMap.values()].filter((s) =>
    s.initialized && s.capabilities?.workspace?.fileOperations?.willRename && isInside(s.workspacePath, oldPath));
  await Promise.all(targets.map(async (state) => {
    const r = await sendRequest(state, 'workspace/willRenameFiles', { files }, 8000);
    const ch = r ? workspaceEditToChanges(r) : undefined;
    if (ch) for (const [u, e] of Object.entries(ch)) (merged[u] ||= []).push(...e);
  }));
  return Object.keys(merged).length ? merged : undefined;
}

export async function lspDocumentSymbols(
  language: string, filePath: string, code: string, workspacePath: string
): Promise<{ success: boolean; symbols: LspDocSymbol[] }> {
  const empty = { success: false, symbols: [] as LspDocSymbol[] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state) return empty;
    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);
    const result = await sendRequest(state, 'textDocument/documentSymbol', { textDocument: { uri } }, 4000);
    if (!Array.isArray(result)) return empty;
    const out: LspDocSymbol[] = [];
    const isMethodOrFunc = (kind: number) => kind === 6 || kind === 9 || kind === 12;
    const isNoisySymbol = (name: string) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === '<unknown>' || trimmed === '<anonymous>' || trimmed === '<function>') return true;
      if (trimmed.startsWith('"') || trimmed.startsWith("'")) return true;
      if (/\b(?:callback|anonymous)\b/i.test(trimmed)) return true;
      if (/\.(?:forEach|catch|then|map|filter|reduce|find|some|every)\b/i.test(trimmed)) return true;
      return false;
    };

    const walk = (items: any[], depth: number, parentKind?: number) => {
      const sorted = [...items].sort((a, b) => {
        const lineA = a.selectionRange?.start.line ?? a.range?.start.line ?? a.location?.range?.start.line ?? 0;
        const lineB = b.selectionRange?.start.line ?? b.range?.start.line ?? b.location?.range?.start.line ?? 0;
        return lineA - lineB;
      });

      for (const s of sorted) {
        if (!s || typeof s !== 'object') continue;
        const name = (s.name || '').trim();
        if (isNoisySymbol(name)) continue;

        // In IDE structure outline: methods/functions do not expose internal local variables or callbacks
        if (parentKind && isMethodOrFunc(parentKind) && s.kind !== 5 && s.kind !== 11 && s.kind !== 10) {
          continue;
        }

        const range = s.range ?? s.location?.range;
        const line = (s.selectionRange?.start.line ?? range?.start.line ?? 0) + 1;
        const endLine = (range?.end.line ?? 0) + 1;
        out.push({
          name, kind: s.kind, detail: s.detail, depth,
          line, endLine,
        });

        if (Array.isArray(s.children)) {
          if (!isMethodOrFunc(s.kind)) {
            walk(s.children, depth + 1, s.kind);
          } else {
            const innerTypes = s.children.filter((c: any) => c.kind === 5 || c.kind === 11 || c.kind === 10);
            if (innerTypes.length > 0) walk(innerTypes, depth + 1, s.kind);
          }
        }
      }
    };
    walk(result, 0);
    out.sort((a, b) => a.line - b.line);
    return { success: true, symbols: out };
  } catch { return empty; }
}

/** Asks JDT.LS (java-debug plugin) for a debug session + the launch details for the main class in `filePath`. */
export async function javaDebugLaunchInfo(workspacePath: string, filePath: string): Promise<{
  port: number; mainClass: string; projectName: string; classPaths: string[]; modulePaths: string[];
}> {
  const root = findProjectRoot(filePath, workspacePath, 'java');
  const state = await getServerWithin('java', root, 60000);
  if (!state?.initialized) throw new Error('The Java language server is not running yet - see Settings > Language Servers.');
  if (!state.ready) throw new Error('The Java project is still importing - try again in a moment.');
  const exec = (command: string, args: any[]) =>
    sendRequest(state, 'workspace/executeCommand', { command, arguments: args }, 30000);

  const mains: any[] | null = await exec('vscode.java.resolveMainClass', [filePathToUri(root)]);
  if (!Array.isArray(mains)) {
    throw new Error('Java debug support is not loaded in the language server yet. Settings > Language Servers > Restart, then try again.');
  }
  const here = fsKey(filePath);
  const main = mains.find((m) => m.filePath && fsKey(m.filePath) === here) || (mains.length === 1 ? mains[0] : null);
  if (!main) throw new Error('No main method found in this file.');
  const cp = await exec('vscode.java.resolveClasspath', [main.mainClass, main.projectName]);
  const port = await exec('vscode.java.startDebugSession', []);
  if (typeof port !== 'number') throw new Error('Could not start the Java debug session.');
  return {
    port, mainClass: main.mainClass, projectName: main.projectName || '',
    modulePaths: cp?.[0] || [], classPaths: cp?.[1] || [],
  };
}

/** Starts a java-debug DAP session in JDT.LS for ATTACHING to an already reachable JDWP port (Android: no main class exists). */
export async function javaDebugAttachInfo(workspacePath: string, filePath: string): Promise<{ port: number }> {
  const root = findProjectRoot(filePath, workspacePath, 'java');
  const state = await getServerWithin('java', root, 60000);
  if (!state?.initialized) throw new Error('The Java language server is not running yet - see Settings > Language Servers.');
  const port = await sendRequest(state, 'workspace/executeCommand', { command: 'vscode.java.startDebugSession', arguments: [] }, 30000);
  if (typeof port !== 'number') throw new Error('Java debug support is not loaded in the language server yet. Settings > Language Servers > Restart, then try again.');
  return { port };
}

/** Queries all running/initialized language servers for workspace symbols matching query. */
export async function lspWorkspaceSymbols(
  workspacePath: string,
  query: string
): Promise<LspWorkspaceSymbolItem[]> {
  const ws = canonicalFsPath(workspacePath);
  const activeServers = [...serverMap.values()].filter(
    (s) => s.initialized && (isInside(ws, s.workspacePath) || isInside(s.workspacePath, ws))
  );
  if (!activeServers.length || !query) return [];

  const results: LspWorkspaceSymbolItem[] = [];
  const tasks = activeServers.map(async (state) => {
    try {
      const resp = await sendRequest(state, 'workspace/symbol', { query }, 3000);
      if (!resp || !Array.isArray(resp)) return;
      for (const item of resp) {
        if (!item || !item.name) continue;
        const loc = item.location;
        const uri = loc?.uri || item.uri;
        if (!uri) continue;
        const filePath = uriToFilePath(uri);
        if (!filePath || filePath.startsWith('jdt://')) continue;
        const range = loc?.range || item.range;
        const line = (range?.start?.line ?? 0) + 1;
        const column = (range?.start?.character ?? 0) + 1;
        const kind = typeof item.kind === 'number'
          ? (LSP_SYMBOL_KINDS[item.kind] || 'symbol')
          : (typeof item.kind === 'string' ? item.kind.toLowerCase() : 'symbol');
        results.push({
          name: item.name,
          kind,
          filePath,
          line,
          column,
        });
      }
    } catch {}
  });

  await Promise.allSettled(tasks);
  return results;
}

export async function lspRequest(
  method: string,
  params: any,
  language: string,
  filePath: string,
  workspacePath: string,
  timeoutMs = 5000,
  code?: string
): Promise<any> {
  if (!GENERIC_LSP_METHODS.has(method)) throw new Error(`Unsupported generic LSP method: ${method}`);
  // only real files on disk have a server-side document (diff-editor "inmemory://" models map to \\model\N)
  if (!filePath || !path.isAbsolute(filePath) || /^[\\/]{2}/.test(filePath) || !fs.existsSync(filePath)) return null;
  const root = findProjectRoot(filePath, workspacePath, language);
  const s = serverMap.get(getServerKey(language, root));     // background requests never START a server (completion / hover / warm-up do)
  if (!s || !s.initialized) return null;
  const cap = METHOD_CAPABILITY[method];
  if (s.brokenMethods?.has(method) || (cap && s.capabilities && !s.capabilities[cap])) {
    throw new LspUnsupportedError(`${method} is not supported by this server`);
  }
  // the server opened the document under THIS uri; Monaco's model.uri.toString() encodes the drive letter differently
  const uri = filePathToUri(filePath);
  if (typeof code === 'string') syncFile(s, uri, languageIdForLang(language, filePath), code);
  else if (!s.docs.has(uri)) return null;
  const fixed = params && typeof params === 'object' && params.textDocument
    ? { ...params, textDocument: { ...params.textDocument, uri } }
    : params;
  return sendRequest(s, method, fixed, timeoutMs);
}
