import * as fs from 'fs';
import * as path from 'path';
import type { RouteContext } from './routeContext';
import {
  getActiveWorkspace,
  setActiveWorkspace,
  warmedFromStatus,
  knownWorkspaces,
} from '../core/state';
import {
  isBroadRoot,
  rememberWorkspace,
  assertTrusted,
  assertReadable,
  allowUris,
  pickFormatter,
} from '../core/security';
import { wholeDocumentEdit, applyOffsetBatches } from '../core/fsHelpers';
import {
  arityCache,
  detectUnresolvedSymbols,
  countTypeParams,
  linePrefixOf,
  siblingSourceHeader,
} from '../services/unresolvedSymbols';
import { bootCompletions } from '../lang/bootCompletions';
import { resolveSymbolDefinition, resolveSymbolHover, searchWorkspaceFiles } from '../languageEngine/languageDefinitionEngine';
import {
  lspCompletion,
  lspHover,
  lspDefinition,
  lspSignature,
  lspCodeAction,
  lspCodeActionResolve,
  lspFormat,
  lspRename,
  lspReferences,
  lspResolveItem,
  cachedDocText,
  lspTailwindCompletions,
  syncDocument,
  getFileDiagnostics,
  getLspServersStatus,
  warmupLspServer,
  isLspReady,
  lspDocumentSymbols,
  warmupWorkspace,
  isLspStarting,
  projectUsesTailwind,
  resetLspFailures,
  closeDocument,
  type LspCompletionResult,
  notifyWorkspaceChanged,
  restartAllLanguageServers,
  lspTailwindColors,
  lspSemanticTokens,
  SEMANTIC_LEGEND,
  lspRequest,
  lspTriggerCharacters,
  lspSwitchSourceHeader,
  lspEditorLanguages,
  lspLanguageAliases,
  lspCustomLanguages,
  noteLanguage,
} from '../lsp/lspManager';
import { jdkImportCandidates } from '../languageEngine/libraryClassResolver';
import { allowRead } from '../security/trustStore';
import { notice } from '../platform/crashLog';
import { externalFormat } from '../projects/formatters';
import { syncToHost } from '../platform/hostSync';

export async function handleLspRoutes({ res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  if (!pathname.startsWith('/api/lsp/')) {
    return false;
  }

  // ONE language list for the whole app: the client adopts it (and caches it for offline starts)
  if (pathname === '/api/lsp/languages') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, languages: lspEditorLanguages(), aliases: lspLanguageAliases(), custom: lspCustomLanguages() }));
    return true;
  }

  // Proactive background LSP server warmup for open tabs & newly active files
  if (pathname === '/api/lsp/warmup') {
    const body = await getBody();
    const { language, workspacePath, filePath } = body;
    if (typeof workspacePath === 'string' && workspacePath) assertTrusted(workspacePath, 'warm up');
    if (typeof language === 'string' && typeof workspacePath === 'string') noteLanguage(workspacePath, language);   // next start boots what you actually use
    void warmupLspServer(language, workspacePath, filePath).catch(() => {});   // never hold the HTTP connection open
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, started: true }));
    return true;
  }

  if (pathname === '/api/lsp/warmup-workspace') {
    const { workspacePath, eager } = await getBody();
    resetLspFailures();
    if (typeof workspacePath === 'string' && workspacePath) {
      const ws = assertTrusted(workspacePath, 'warm up');   // this assignment feeds trustedRoots(): it must not widen trust by itself
      setActiveWorkspace(ws);
      if (!isBroadRoot(ws)) { rememberWorkspace(ws); knownWorkspaces.add(ws); syncToHost('known', ws); }
    }
    const languages = typeof workspacePath === 'string' ? warmupWorkspace(workspacePath, eager !== false) : [];
    if (languages.includes('java')) void jdkImportCandidates('Object');   // spawns `jar tf src.zip`: only worth it for Java projects
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, languages }));
    return true;
  }

  if (pathname === '/api/lsp/documentSymbols') {
    const { language, filePath, code, workspacePath } = await getBody();
    const r = await lspDocumentSymbols(language, filePath, code, workspacePath);
    res.writeHead(200);
    res.end(JSON.stringify(r));
    return true;
  }

  if (pathname === '/api/lsp/close') {
    const { filePath } = await getBody();
    if (typeof filePath === 'string') closeDocument(filePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/lsp/sync') {
    const { language, filePath, code, workspacePath, batches, expectLen } = await getBody();
    let synced = false;
    let text: string | undefined = typeof code === 'string' ? code : undefined;
    if (text === undefined && Array.isArray(batches) && typeof language === 'string' && typeof filePath === 'string') {
      const base = cachedDocText(language, filePath, String(workspacePath || getActiveWorkspace()));
      const applied = base === undefined ? null : applyOffsetBatches(base, batches);
      if (applied === null || (typeof expectLen === 'number' && applied.length !== expectLen)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, synced: false, needCode: true }));    // desync: the client resends the full text
        return true;
      }
      text = applied;
    }
    if (typeof language === 'string' && typeof filePath === 'string' && typeof text === 'string') {
      synced = await syncDocument(language, filePath, text, workspacePath || '');
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, synced }));
    return true;
  }

  // Completion: the language server is the answer. Boot fallback (keywords/snippets/symbols) only when it cannot answer.
  if (pathname === '/api/lsp/completion') {
    const body = await getBody();
    const language = typeof body.language === 'string' ? body.language : '';
    const code = typeof body.code === 'string' ? body.code : '';
    const line = typeof body.line === 'number' ? body.line : 1;
    const column = typeof body.column === 'number' ? body.column : 1;
    const filePath = typeof body.filePath === 'string' ? body.filePath : '';
    const workspacePath = typeof body.workspacePath === 'string' ? body.workspacePath : '';
    const ctx = typeof body.ctx === 'string' ? body.ctx : 'code';   // 'code' | 'string' | 'classname' | 'comment' (client tokenizer)

    let aborted = false;
    res.on('close', () => { if (!res.writableFinished) aborted = true; });
    const send = (payload: object): boolean => { res.writeHead(200); res.end(JSON.stringify(payload)); return true; };

    if (ctx === 'comment') return send({ success: true, completions: [] });

    if (ctx === 'classname' && projectUsesTailwind(filePath, workspacePath)) {
      try {
        const ext = path.extname(filePath).toLowerCase();
        const twLanguage = ({ '.tsx': 'typescriptreact', '.jsx': 'javascriptreact', '.ts': 'typescript', '.js': 'javascript', '.vue': 'vue', '.css': 'css' } as Record<string, string>)[ext] ?? 'html';
        const tw = await lspTailwindCompletions(filePath, code, line, column, workspacePath, twLanguage);
        if (tw.success && tw.completions.length > 0) return send({ success: true, source: 'lsp', completions: tw.completions.slice(0, 300) });
      } catch (e) { console.error('[backendServer] tailwind LSP completion failed:', e); }
      return send({ success: true, completions: [] });          // client keeps its bundled catalogue as the only static gap-filler
    }

    let lspResult: LspCompletionResult = { success: false, completions: [] };
    try { lspResult = await lspCompletion(language, filePath, code, line, column, workspacePath); } catch {}
    if (aborted) return true;

    // A warm server that says "nothing" is right. A cold / importing one is not trusted.
    if (lspResult.success && (lspResult.completions.length > 0 || isLspReady(language, filePath, workspacePath))) {
      return send({
        success: true, source: 'lsp', isIncomplete: !!lspResult.isIncomplete,
        completions: lspResult.completions.map((c: any, i: number) => ({ ...c, sortText: `0_${c.sortText ?? String(i).padStart(5, '0')}` })),
      });
    }
    if (ctx === 'string' || ctx === 'classname') return send({ success: true, completions: [] });

    // isIncomplete => Monaco re-queries on the next keystroke until the real server answers
    return send({
      success: true, source: 'boot',
      isIncomplete: isLspStarting(language, filePath, workspacePath),
      completions: bootCompletions(language, linePrefixOf(code, line, column), workspacePath),
    });
  }

  if (pathname === '/api/lsp/workspace-changed') {
    const { workspacePath } = await getBody();
    if (typeof workspacePath === 'string' && workspacePath) notifyWorkspaceChanged(workspacePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/lsp/restart') {
    const { workspacePath, clean } = await getBody();
    restartAllLanguageServers(typeof workspacePath === 'string' ? workspacePath : getActiveWorkspace(), clean === true);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/lsp/uses-tailwind') {
    const fp = url.searchParams.get('filePath') || '';
    const ws = url.searchParams.get('workspacePath') || '';
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, usesTailwind: projectUsesTailwind(fp, ws) }));
    return true;
  }

  if (pathname === '/api/lsp/documentColor') {
    const { filePath, code, workspacePath } = await getBody();
    let colors: any[] = [];
    const ws = typeof workspacePath === 'string' && workspacePath ? workspacePath : getActiveWorkspace();
    if (typeof filePath === 'string' && typeof code === 'string' && projectUsesTailwind(filePath, ws)) {
      const ext = path.extname(filePath).toLowerCase();
      const twLanguage = ({ '.tsx': 'typescriptreact', '.jsx': 'javascriptreact', '.ts': 'typescript', '.js': 'javascript', '.vue': 'vue', '.css': 'css' } as Record<string, string>)[ext] ?? 'html';
      colors = await lspTailwindColors(filePath, code, ws, twLanguage);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, colors }));
    return true;
  }

  // Lazy LSP Completion Item Resolve Endpoint (on-demand Javadoc, documentation, auto-imports)
  if (pathname === '/api/lsp/resolve') {
    const body = await getBody();
    const { language, filePath, workspacePath, item } = body;
    const resolved = await lspResolveItem(language, filePath, workspacePath, item);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, item: resolved }));
    return true;
  }

  // Go to Definition (Ctrl+Click / F12)
  if (pathname === '/api/lsp/definition') {
    const body = await getBody();
    const { word, line, column, filePath, code, workspacePath, language } = body;
    // Try real LSP definition first
    const lspDef = await lspDefinition(language, filePath, code, line, column, workspacePath);
    if (lspDef.found && lspDef.filePath && fs.existsSync(lspDef.filePath)) {
      allowRead(lspDef.filePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...lspDef }));
      return true;
    }
    if (isLspReady(language, filePath, workspacePath)) {      // a ready server's "not found" is the answer
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, found: false }));
      return true;
    }
    // Fall back to regex engine (only while no real server can answer)
    const def = await resolveSymbolDefinition(word, line, column, filePath, code, workspacePath);
    if (def?.found && def.filePath) allowRead(def.filePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, ...def }));
    return true;
  }

  // Number of type parameters of the type under the cursor (List -> 1, Map -> 2), read from its real declaration
  if (pathname === '/api/lsp/typeParams') {
    const { language, filePath, code, line, column, name, workspacePath } = await getBody();
    let arity = 0;
    try {
      let def: any = await lspDefinition(language, filePath, code, line, column, workspacePath);
      if (!def?.found) def = await resolveSymbolDefinition(name, line, column, filePath, code, workspacePath);
      if (def?.found && def.filePath && fs.existsSync(def.filePath)) {
        const key = `${def.filePath}|${name}`;
        if (!arityCache.has(key) && fs.statSync(def.filePath).size < 2_000_000) {
          arityCache.set(key, countTypeParams(fs.readFileSync(def.filePath, 'utf-8'), String(name)));
        }
        arity = arityCache.get(key) ?? 0;
      }
    } catch {}
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, arity }));
    return true;
  }

  // Hover Tooltip (Resolved Datatype, Javadocs, Docstrings)
  if (pathname === '/api/lsp/hover') {
    const body = await getBody();
    const { word, line, column, filePath, code, workspacePath, language } = body;
    const lspHov = await lspHover(language, filePath, code, line, column, workspacePath);
    if (lspHov.found) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...lspHov }));
      return true;
    }
    if (isLspReady(language, filePath, workspacePath)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, found: false }));
      return true;
    }
    const hover = resolveSymbolHover(word, line, column, filePath, code, workspacePath, language);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, ...hover }));
    return true;
  }

  // Signature Help (Parameter Hints for methods and annotations)
  if (pathname === '/api/lsp/signature') {
    const body = await getBody();
    const { line, column, filePath, code, workspacePath, language } = body;
    const lspSig = await lspSignature(language, filePath, code, line, column, workspacePath);
    if (lspSig.found && lspSig.signatures && lspSig.signatures.length > 0) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...lspSig }));
      return true;
    }
    if (isLspReady(language, filePath, workspacePath)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, found: false, signatures: [] }));
      return true;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, found: false, signatures: [] }));   // never a fabricated signature
    return true;
  }

  // Code Actions / Quick Fixes (Alt+Enter)
  if (pathname === '/api/lsp/codeAction') {
    const body = await getBody();
    const { language, filePath, code, range, workspacePath, only } = body;
    const result = await lspCodeAction(language, filePath, code, range, workspacePath, Array.isArray(only) ? only : undefined);
    res.writeHead(200);
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/lsp/codeActionResolve') {
    const { language, filePath, workspacePath, raw } = await getBody();
    res.writeHead(200);
    res.end(JSON.stringify(await lspCodeActionResolve(language, filePath, workspacePath, raw)));
    return true;
  }

  if (pathname === '/api/lsp/triggers') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, triggers: lspTriggerCharacters() }));
    return true;
  }

  if (pathname === '/api/lsp/semanticLegend') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, legend: SEMANTIC_LEGEND }));
    return true;
  }

  if (pathname === '/api/lsp/semanticTokens') {
    const { language, filePath, code, workspacePath } = await getBody();
    res.writeHead(200);
    res.end(JSON.stringify(await lspSemanticTokens(language, filePath, code, workspacePath)));
    return true;
  }

  if (pathname === '/api/lsp/request') {
    const body = await getBody();
    const { method, params, language, filePath, timeoutMs } = body;
    const workspacePath = body.workspacePath || getActiveWorkspace();
    try {
      const result = await lspRequest(method, params, language, filePath, workspacePath, timeoutMs, typeof body.code === 'string' ? body.code : undefined);
      if (result) allowUris(result);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, result }));
    } catch (e: any) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, error: e.message, unsupported: e?.name === 'LspUnsupportedError' }));
    }
    return true;
  }

  // Document Formatting (Ctrl+Alt+L)
  if (pathname === '/api/lsp/format') {
    const body = await getBody();
    const { language, filePath, code, workspacePath, options, range } = body;
    if (!range && typeof code === 'string' && typeof filePath === 'string' && typeof language === 'string') {
      const canon = lspLanguageAliases()[language.toLowerCase()] ?? language.toLowerCase();
      const choice = pickFormatter(canon, workspacePath);
      if (choice) {
        const r = await externalFormat({
          formatter: choice, filePath, code,
          cwd: typeof workspacePath === 'string' && workspacePath && fs.existsSync(workspacePath) ? workspacePath : path.dirname(filePath),
        });
        if (r.ok) {
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, edits: r.text === code ? [] : [wholeDocumentEdit(code, r.text)] }));
          return true;
        }
        notice('error', r.error);                 // then fall back to the language server
      }
    }
    const result = await lspFormat(language, filePath, code, workspacePath, options, range);
    res.writeHead(200);
    res.end(JSON.stringify(result));
    return true;
  }

  // Symbol Rename (Shift+F6)
  if (pathname === '/api/lsp/rename') {
    const body = await getBody();
    const { language, filePath, code, line, column, newName, workspacePath } = body;
    const result = await lspRename(language, filePath, code, line, column, newName, workspacePath);
    res.writeHead(200);
    res.end(JSON.stringify(result));
    return true;
  }

  // Unresolved References & Quick Fix Diagnostics (/api/lsp/unresolved)
  if (pathname === '/api/lsp/unresolved') {
    const body = await getBody();
    const { language, code, filePath, workspacePath } = body;
    if (isLspReady(language, filePath, workspacePath)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, unresolved: [], lspActive: true }));
      return true;
    }
    if (isLspStarting(language, filePath, workspacePath)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, unresolved: [], pending: true }));
      return true;
    }
    const unresolved = detectUnresolvedSymbols(language, code, filePath, workspacePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, unresolved }));
    return true;
  }

  // Find Usages / References (Alt+F7)
  if (pathname === '/api/lsp/references') {
    const body = await getBody();
    const { word, language, filePath, code, line, column, workspacePath } = body;
    if (language && filePath && code && typeof line === 'number' && typeof column === 'number') {
      const lspRef = await lspReferences(language, filePath, code, line, column, workspacePath);
      if (lspRef.success && lspRef.references.length > 0) {
        for (const r of lspRef.references) if (r.filePath) allowRead(r.filePath);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, references: lspRef.references }));
        return true;
      }
    }
    if (isLspReady(language, filePath, workspacePath)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, references: [] }));
      return true;
    }
    let references: Array<{ filePath: string; line: number; column: number; lineContent: string; relPath: string }> = [];
    if (word && workspacePath && !isBroadRoot(workspacePath)) {
      // async, time-sliced scan with word boundaries
      const esc = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      references = await searchWorkspaceFiles(workspacePath, `(?<![\\w$])${esc}(?![\\w$])`, true, true, undefined, 100);
      for (const r of references) if (r.filePath) allowRead(r.filePath);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, references }));
    return true;
  }

  // LSP File Diagnostics
  if (pathname === '/api/lsp/diagnostics') {
    const filePath = url.searchParams.get('filePath') || '';
    const diagnostics = getFileDiagnostics(filePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, diagnostics }));
    return true;
  }

  // LSP Servers Health Status
  if (pathname === '/api/lsp/status') {
    const wsParam = url.searchParams.get('workspacePath') || '';
    const workspacePath = wsParam || process.cwd();
    if (wsParam && !warmedFromStatus.has(wsParam)) {      // two windows polling alternately used to flip activeWorkspace and re-run detection every poll
      try {
        const trusted = assertTrusted(wsParam, 'inspect');
        warmedFromStatus.add(wsParam);
        if (!getActiveWorkspace()) setActiveWorkspace(trusted);
        warmupWorkspace(trusted);
      } catch { /* not opened / granted yet: the next poll retries */ }
    }
    const servers = getLspServersStatus(workspacePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, servers }));
    return true;
  }

  // ---------------- C/C++ header <-> source ----------------
  if (pathname === '/api/lsp/switchSourceHeader') {
    const { filePath, code, workspacePath } = await getBody();
    const abs = assertReadable(String(filePath || ''));
    const ws = typeof workspacePath === 'string' && workspacePath ? workspacePath : getActiveWorkspace();
    let target: string | null = null;
    try { target = await lspSwitchSourceHeader(abs, ws, typeof code === 'string' ? code : undefined); } catch {}
    if (!target || !fs.existsSync(target)) target = await siblingSourceHeader(abs, ws);
    if (target) allowRead(target);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, found: !!target, filePath: target }));
    return true;
  }

  return false;
}
