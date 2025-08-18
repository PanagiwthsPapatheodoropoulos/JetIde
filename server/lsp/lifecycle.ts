import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { resolveSpawn } from '../platform/spawnUtil';
import { ensureJavaDebugBundle, getCachedJavaDebugBundle, invalidateJavaRuntimeCache } from '../lspBootstrap/lspBootstrap';
import {
  INITIALIZE_TIMEOUT_MS,
  RETRY_COOLDOWN_MS,
  CLIENT_CAPABILITIES,
  type LspSettings,
  type ServerState,
} from './types';
import {
  serverMap,
  lastErrors,
  warnedAt,
  lombokBroken,
  emitStatus,
  failedServers,
  getShuttingDown,
  setShuttingDown,
  restartCount,
  spawningServers,
  failCounts,
  abortedOnPurpose,
  stoppedOnPurpose,
  coldWaited,
  lombokRetried,
  lockRetried,
  cleanBoot,
  cleanBootTried,
  retrying,
  exitWaiters,
  lockedWorkspaces,
  hibernated,
} from './state';
import {
  extraFor,
  langKeyOf,
  getServerKey,
  canonicalFsPath,
  filePathToUri,
  findProjectRoot,
} from './registry';
import {
  encodeMessage,
  parseMessagesFromBuffer,
  killTree,
  recordLatency,
  sendRequest,
  sendNotification,
  workspaceEditToChanges,
} from './jsonRpc';
import { resolveServerCommand } from './binaryResolution';
import {
  readStartupLog,
  classifyExit,
  explainExit,
  getSetting,
  buildJavaSettings,
  buildOtherInitOptions,
} from './configBuilders';
import { handlePublishDiagnostics } from './diagnostics';

/**
 * True only when a server is spawned AND its project has finished importing.
 * Callers use this to decide whether to wait for real results or fall back fast.
 */
export function isLspReady(language: string, filePath: string, workspacePath: string): boolean {
  const s = serverMap.get(getServerKey(language, findProjectRoot(filePath, workspacePath, language)));
  return !!(s && s.initialized && s.ready);
}

export function isLspStarting(language: string, filePath: string, workspacePath: string): boolean {
  const key = getServerKey(language, findProjectRoot(filePath, workspacePath, language));
  const s = serverMap.get(key);
  return spawningServers.has(key) || hibernated.has(langKeyOf(language)) || !!(s && (!s.initialized || !s.ready));
}

/** Called when Settings change or a project is (re)opened: forget cooldowns so servers retry immediately. */
export function resetLspFailures(): void {
  failedServers.clear();
  failCounts.clear();
  coldWaited.clear();
  lastErrors.clear();
  lombokRetried.clear();
  cleanBootTried.clear();
}

/** The first JDT.LS completion pays for building the type index. Pay it now, in the background. */
export function primeServer(state: ServerState): void {
  if (state.language.toLowerCase() !== 'java') return;
  const first = [...state.docs.entries()][0];
  if (!first) return;
  const [uri, doc] = first;
  const last = Math.max(0, doc.text.split('\n').length - 1);
  void sendRequest(state, 'textDocument/completion',
    { textDocument: { uri }, position: { line: last, character: 0 }, context: { triggerKind: 1 } }, 30000);
}

function handleServerRequest(state: ServerState, msg: any): void {
  const respond = (result: any) => {
    try {
      state.proc.stdin!.write(encodeMessage({ jsonrpc: '2.0', id: msg.id, result }));
    } catch {}
  };

  switch (msg.method) {
    case 'client/registerCapability':
    case 'client/unregisterCapability':
      respond(null);
      break;

    case 'window/workDoneProgress/create':
      respond(null);
      break;

    case 'workspace/workspaceFolders':
      respond([{ uri: filePathToUri(state.workspacePath), name: path.basename(state.workspacePath) }]);
      break;

    case 'workspace/configuration': {
      // Server-polled settings. Answer from the SAME settings object we passed in
      // `initializationOptions`, so JDT.LS / pyright / tailwind never receive an
      // empty object that would silently reset the preferences set at init time.
      const items = msg.params?.items ?? [];
      const result = items.map((item: any) => {
        const section = item.section || '';
        const fromSettings = getSetting(state.settings, section);
        if (fromSettings !== undefined && fromSettings !== null &&
            !(typeof fromSettings === 'object' && !Array.isArray(fromSettings) && Object.keys(fromSettings).length === 0)) {
          return fromSettings;
        }
        if (section === 'eslint' || section.startsWith('eslint.') || state.language === 'eslint') {
          return {
            validate: 'on',
            run: 'onType',
            workingDirectory: { mode: 'auto' },
            nodePath: null,
            codeAction: { disableRuleComment: { enable: true }, showDocumentation: { enable: true } },
          };
        }
        if (section.startsWith('python')) {
          return { analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true, diagnosticMode: 'workspace' } };
        }
        if (section.startsWith('tailwindCSS')) {
          return {
            classAttributes: ['class', 'className', 'clsx', 'twMerge', 'cva', 'classes', 'classNames'],
            emmetCompletions: false,
            includeLanguages: {},
          };
        }
        return {};
      });
      respond(result);
      break;
    }

    case 'workspace/applyEdit': {
      // Only while a code-action command runs: capture the edit and hand it to the editor.
      const ch = workspaceEditToChanges(msg.params?.edit);
      if (state.editSink && ch) { state.editSink.push(ch); respond({ applied: true }); }
      else respond({ applied: false });
      break;
    }

    default:
      respond(null);
  }
}

/** Interactive requests (hover, signature...) must never sit behind a 60s JDT.LS boot. */
export function getServerWithin(language: string, root: string, ms: number): Promise<ServerState | null> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    getOrSpawnServer(language, root),
    new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export async function getOrSpawnServer(language: string, workspacePath: string): Promise<ServerState | null> {
  workspacePath = canonicalFsPath(workspacePath);
  const key = getServerKey(language, workspacePath);
  const inflight = spawningServers.get(key);          // checked first: a booting server is not "existing but uninitialised"
  if (inflight) return inflight;
  const existing = serverMap.get(key);
  if (existing) {
    if (existing.initPromise) await existing.initPromise;
    return existing.initialized ? existing : null;
  }
  const failedAt = failedServers.get(key);
  const failures = failCounts.get(key) || 0;
  const cooldown = Math.min(RETRY_COOLDOWN_MS * 2 ** Math.max(0, failures - 1), 5 * 60_000);
  if (failedAt && Date.now() - failedAt < cooldown) return null;

  const p = (async () => {
    const dying = exitWaiters.get(key);
    if (dying && !serverMap.has(key)) await Promise.race([dying, new Promise((r) => setTimeout(r, 8000))]);
    let s = await spawnServer(language, workspacePath, key);
    // Lombok agent crashed JDT.LS at boot: retry once right away without it (no cooldown)
    if (!s && lombokBroken.has(workspacePath) && !lombokRetried.has(key)) {
      lombokRetried.add(key);
      failedServers.delete(key);
      s = await spawnServer(language, workspacePath, key);
    }
    if (s) failCounts.delete(key);
    else if (!abortedOnPurpose.delete(key)) failCounts.set(key, failures + 1);
    return s;
  })().finally(() => { spawningServers.delete(key); emitStatus(); });
  spawningServers.set(key, p);
  emitStatus();
  return p;
}

async function spawnServer(language: string, workspacePath: string, key: string): Promise<ServerState | null> {
  const lk = langKeyOf(language);
  hibernated.delete(lk);
  const isJava = language.toLowerCase() === 'java';

  const cmd = await resolveServerCommand(language, workspacePath);
  if (!cmd) {
    lastErrors.set(lk, lastErrors.get(lk) || `No ${language} language server available`);
    failedServers.set(key, Date.now());
    return null;
  }

  if (cmd.binary === 'node') {
    cmd.binary = process.execPath;
    const env: Record<string, string> = { ...(cmd.env || {}) };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    // NODE_OPTIONS (not argv) so tsserver, which typescript-language-server forks, inherits the cap too.
    const heapMb = extraFor(language)?.heapMb ?? ({ typescript: 1024, python: 1024, tailwindcss: 768 } as Record<string, number>)[langKeyOf(language)] ?? 512;
    const inherited = process.env.NODE_OPTIONS || '';
    env.NODE_OPTIONS = /--max-old-space-size/.test(inherited) ? inherited : `${inherited} --max-old-space-size=${heapMb}`.trim();
    cmd.env = env;
  }
  let proc: ChildProcess;
  try {
    const sp = resolveSpawn(cmd.binary, cmd.args);
    proc = spawn(sp.file, sp.args, {
      cwd: workspacePath,
      env: { ...process.env, ...(cmd.env || {}) },
      windowsHide: true,
      windowsVerbatimArguments: sp.verbatim,
    });
  } catch (e: any) {
    lastErrors.set(lk, `Failed to spawn ${cmd.name}: ${e.message}`);
    failedServers.set(key, Date.now());
    return null;
  }
  if (!proc.stdout || !proc.stdin) { killTree(proc); return null; }
  proc.stdin.on('error', () => {});         // EPIPE after the server dies must not take the backend down
  if (cmd.dataDir && proc.pid) { try { fs.writeFileSync(path.join(cmd.dataDir, '.jetide-pid'), String(proc.pid)); } catch {} }

  const state: ServerState = {
    language, workspacePath, proc,
    pendingRequests: new Map(), openedUris: new Set(), docs: new Map(), msgId: 1,
    buffer: Buffer.alloc(0), initialized: false, ready: false,
    stderrTail: [], spawnedAt: Date.now(), lastUsed: Date.now(), usedLombok: !!cmd.usedLombok, progressTokens: new Set(),
  };
  serverMap.set(key, state);
  state.dataDir = cmd.dataDir;
  state.cfgDir = cmd.cfgDir;
  exitWaiters.set(key, new Promise<void>((r) => proc.once('exit', () => r())));

  proc.stdout.on('data', (chunk: Buffer) => {
    state.buffer = state.buffer.length ? Buffer.concat([state.buffer, chunk]) : chunk;
    const [messages, rest] = parseMessagesFromBuffer(state.buffer);
    state.buffer = rest;
    for (const msg of messages) {
      if (msg.id !== undefined && !msg.method && state.pendingRequests.has(msg.id)) {
        const pending = state.pendingRequests.get(msg.id)!;
        state.pendingRequests.delete(msg.id);
        clearTimeout(pending.timer);
        if (pending.t0 && pending.method) recordLatency(state, pending.method, Date.now() - pending.t0);   // real answers only (not cancellations)
        if (msg.error && msg.error.code !== -32800 && msg.error.code !== -32801) {   // cancelled / content modified are normal
          const errText = `${msg.error.message ?? ''} ${String(msg.error.data ?? '')}`;
          if (pending.method && (msg.error.code === -32601 || /Unhandled method|Method not found|UnsupportedOperationException/i.test(errText))) {
            // this server simply cannot do it: remember, stay silent, never ask again
            (state.brokenMethods ??= new Set()).add(pending.method);
          } else {
            const sig = `${pending.method}|${String(msg.error.data ?? msg.error.message).slice(0, 120)}`;
            if ((warnedAt.get(sig) ?? 0) + 30_000 < Date.now()) {
              warnedAt.set(sig, Date.now());
              console.warn(`[lsp ${key}] ${pending.method ?? 'request'} failed:`, String(msg.error.message).slice(0, 160), '|', String(msg.error.data ?? '').split(/\r?\n/)[0].slice(0, 200));
            }
          }
        }
        pending.resolve(msg.error ? null : (msg.result ?? null));
      } else if (msg.id !== undefined && msg.method) {
        handleServerRequest(state, msg);
      } else if (msg.method === 'textDocument/publishDiagnostics' && msg.params) {
        handlePublishDiagnostics(state, msg.params);
      } else if (msg.method === 'language/status' && msg.params) {
        // JDT.LS readiness signal (ServiceReady / Started) + progress messages.
        const { type, message } = msg.params;
        if (message) state.progress = message;
        if (type === 'ServiceReady' || type === 'Started' || message === 'Ready') {
          state.ready = true;
          state.progress = undefined;
          primeServer(state);
        }
        if (type === 'Error') lastErrors.set(lk, message || 'language server error');
        emitStatus();
      } else if (msg.method === '$/progress' && msg.params?.value) {
        const v = msg.params.value;
        const tok = msg.params.token;
        if (v.kind === 'begin') state.progressTokens.add(tok);
        if (v.kind === 'end') {
          state.progressTokens.delete(tok);
          state.progress = undefined;
          // all work-done progress finished and nothing new started for 2.5s => the project is imported (ServiceReady is not always sent)
          if (!state.ready && state.initialized && state.progressTokens.size === 0) {
            setTimeout(() => {
              if (serverMap.get(key) === state && !state.ready && state.progressTokens.size === 0) { state.ready = true; primeServer(state); emitStatus(); }
            }, 2500);
          }
        } else {
          state.progress = [v.title, v.message, v.percentage != null ? `${v.percentage}%` : ''].filter(Boolean).join(' ');
        }
        emitStatus();
      }
    }
  });

  proc.stderr?.on('data', (chunk: Buffer) => {
    state.stderrTail.push(...chunk.toString('utf8').split(/\r?\n/).filter(Boolean));
    if (state.stderrTail.length > 60) state.stderrTail.splice(0, state.stderrTail.length - 60);
  });

  let gone = false;
  const onGone = (code: number | null, reason?: string) => {
    if (gone) return;
    gone = true;
    coldWaited.delete(key);
    if (state.dataDir) fs.rmSync(path.join(state.dataDir, '.jetide-pid'), { force: true });   // clean exit: nothing to reap next time
    for (const [, p] of state.pendingRequests) { clearTimeout(p.timer); p.resolve(null); }
    state.pendingRequests.clear();
    if (serverMap.get(key) === state) serverMap.delete(key);
    if (stoppedOnPurpose.has(state)) { emitStatus(); return; }        // pruned / restarted by us: no crash handling, no auto-restart
    const tail = state.stderrTail.join('\n');
    const logText = isJava && !state.initialized ? readStartupLog([state.dataDir, state.cfgDir]) : '';
    const kind = classifyExit(code, `${tail}\n${logText}`);
    const lockedWorkspace = kind === 'lock';
    if (kind === 'bundles' || kind === 'jdk') invalidateJavaRuntimeCache();   // next spawn re-scans / downloads the right JDK
    if (!state.initialized) lastErrors.set(lk, reason || explainExit(code, tail, logText));
    if (isJava && !state.initialized && (kind === 'corrupt' || kind === 'bundles') && !lockedWorkspaces.has(workspacePath)) {
      if (cleanBootTried.has(key)) { lockedWorkspaces.add(workspacePath); lombokBroken.add(workspacePath); }
      else cleanBootTried.add(key);
      cleanBoot.add(workspacePath);
      retrying.add(lk);
      setTimeout(() => {
        retrying.delete(lk); failedServers.delete(key); failCounts.delete(key); lastErrors.delete(lk);
        void getOrSpawnServer(language, workspacePath);
      }, 800);
    } else if (lockedWorkspace && !state.initialized && !lockedWorkspaces.has(workspacePath)) {
      // 1st failure: spawn again (reaps the orphan). 2nd failure: boot on a private data dir so no orphan can block us.
      if (lockRetried.has(key)) lockedWorkspaces.add(workspacePath);
      lockRetried.add(key);
      setTimeout(() => lockRetried.delete(key), 60_000).unref?.();
      setTimeout(() => {
        failedServers.delete(key);
        failCounts.delete(key);
        lastErrors.delete(lk);
        void getOrSpawnServer(language, workspacePath);
      }, 1500);
    } else if (!lockedWorkspace && state.usedLombok && !state.initialized && Date.now() - state.spawnedAt < 30000) {
      // A Lombok java-agent that crashed JDT.LS at boot: retry once without it (never blamed for a lock any more).
      lombokBroken.add(workspacePath);
      failedServers.delete(key);
    } else {
      failedServers.set(key, Date.now());
      // crashed after a good start: bring it back transparently (max 3 times / 10 min)
      if (state.initialized && !getShuttingDown()) {
        const n = (restartCount.get(key) || 0) + 1;
        restartCount.set(key, n);
        setTimeout(() => restartCount.delete(key), 10 * 60_000).unref?.();
        if (n <= 3) setTimeout(() => { failedServers.delete(key); void getOrSpawnServer(language, workspacePath); }, 1500);
      }
    }
    emitStatus();
  };
  proc.on('exit', (code) => onGone(code));
  proc.on('error', (err) => { onGone(null, `Process error: ${err.message}`); });
  let javaSettings: LspSettings | null = null;
  let javaDebugBundle: string | null = null;
  try {
    javaSettings = isJava ? await buildJavaSettings(workspacePath) : null;
    javaDebugBundle = isJava ? getCachedJavaDebugBundle() : null;
    if (isJava && !javaDebugBundle) void ensureJavaDebugBundle().catch(() => null);   // downloads in the background, used from the next start
    state.settings = isJava
      ? (javaSettings as LspSettings)
      : ((await buildOtherInitOptions(language, workspacePath, cmd)) as LspSettings);
  } catch (err: any) {
    killTree(proc);
    serverMap.delete(key);
    lastErrors.set(lk, `Failed to initialize settings for ${cmd.name}: ${err.message}`);
    failedServers.set(key, Date.now());
    emitStatus();
    return null;
  }

  state.initPromise = (async () => {
    try {
      const init = await sendRequest(state, 'initialize', {
        processId: process.pid,
        clientInfo: { name: 'JetIDE', version: '1.0.0' },
        rootUri: filePathToUri(workspacePath),
        rootPath: workspacePath,
        capabilities: CLIENT_CAPABILITIES,
        workspaceFolders: [{ uri: filePathToUri(workspacePath), name: path.basename(workspacePath) }],
        initializationOptions: isJava
          ? {
              settings: javaSettings,
              bundles: javaDebugBundle ? [javaDebugBundle] : [],
              workspaceFolders: [filePathToUri(workspacePath)],
              extendedClientCapabilities: {
                classFileContentsSupport: true,
                advancedOrganizeImportsSupport: false,   // true makes JDT.LS answer with a client command that expects a chooser UI; false returns a plain edit
              },
            }
          : (state.settings ?? {}),
      }, INITIALIZE_TIMEOUT_MS);

      // `sendRequest` resolves null on timeout/crash - never trust it blindly.
      if (!init || !init.capabilities) throw new Error('initialize timed out or was rejected');

      state.capabilities = init.capabilities;
      const syncCap = init.capabilities.textDocumentSync;
      state.incremental = (typeof syncCap === 'number' ? syncCap : syncCap?.change) === 2;
      const semCap = init.capabilities.semanticTokensProvider;
      if (semCap?.legend && (semCap.full === true || typeof semCap.full === 'object')) state.semanticLegend = semCap.legend;
      sendNotification(state, 'initialized', {});
      // Push the SAME settings we initialised with - never an empty object.
      sendNotification(state, 'workspace/didChangeConfiguration', { settings: state.settings ?? {} });

      state.initialized = true;
      if (isJava) {
        // Fallback so we never show "importing" forever if ServiceReady is missed.
        setTimeout(() => {
          if (serverMap.get(key) === state && !state.ready) { state.ready = true; emitStatus(); }
        }, 120_000);
      } else {
        state.ready = true;
      }
      lastErrors.delete(lk);
      return true;
    } catch (e: any) {
      if (!stoppedOnPurpose.has(state)) lastErrors.set(lk, lastErrors.get(lk) || e.message);
      return false;
    } finally {
      state.initPromise = undefined;
      emitStatus();
    }
  })();

  const ok = await state.initPromise;
  if (!ok) {
    killTree(proc);
    if (serverMap.get(key) === state) serverMap.delete(key);
    if (stoppedOnPurpose.has(state)) abortedOnPurpose.add(key);   // user switched project mid-boot: reopening must start at once
    else failedServers.set(key, Date.now());
    return null;
  }
  emitStatus();
  return state;
}

export function stopServer(key: string, state: ServerState): void {
  stoppedOnPurpose.add(state);
  try {
    state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', id: state.msgId++, method: 'shutdown', params: null }));
    state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: 'exit', params: null }));
  } catch {}
  serverMap.delete(key);
  killTree(state.proc);
}

export function shutdownAllServers(): void {
  setShuttingDown(true);
  for (const [, state] of serverMap) {
    try {
      const id = state.msgId++;
      state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', id, method: 'shutdown', params: null }));
      state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: 'exit', params: null }));
    } catch {}
    // With shell:true on Windows, SIGTERM only kills the cmd.exe wrapper, leaking
    // the JVM - so tear down the entire process tree instead.
    killTree(state.proc);
  }
  serverMap.clear();
  spawningServers.clear();
}
