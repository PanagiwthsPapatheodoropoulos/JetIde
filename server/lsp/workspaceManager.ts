import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { resolveDesktopDir } from '../platform/platform';
import { isExcludedDir } from '../fs/excludes';
import { bumpContent, bumpStructure } from '../fs/fsEpoch';
import { getBootstrapStatus } from '../lspBootstrap/lspBootstrap';
import { EXTRA_SERVERS, EXTRA_BY_LANG } from './lspExtraServers';
import {
  HEAVY_LANGS,
  COLD_START_LANGS,
  MID_LANGS,
  type LspServerStatus,
} from './types';
import {
  serverMap,
  fileDiagnostics,
  fileServerDiags,
  diagnosticPaths,
  diagnosticsListeners,
  lastErrors,
  emitStatus,
  getShuttingDown,
  spawningServers,
  cleanBoot,
  retrying,
  hibernated,
  getLspIdleMinutes,
  getKeptWorkspaces,
  buildSyncTimers,
} from './state';
import {
  LSP_LANGUAGES,
  langKeyOf,
  getServerKey,
  canonicalFsPath,
  filePathToUri,
  uriToFilePath,
  fsKey,
  isInside,
  rootCache,
  findProjectRoot,
  hasTailwindDep,
  languageIdForLang,
} from './registry';
import { sendNotification, syncFile } from './jsonRpc';
import { resolveServerCommandQuick, resolveOnPathSyncSafe } from './binaryResolution';
import { purgeDiagnosticsOutside } from './diagnostics';
import { resetLspFailures, primeServer, getOrSpawnServer, stopServer } from './lifecycle';

export function getLspServersStatus(workspacePath: string): LspServerStatus[] {
  const languages = LSP_LANGUAGES;

  return languages.map(({ lang, name }) => {
    const active = Array.from(serverMap.values()).find((s) => langKeyOf(s.language) === lang);
    if (active) {
      if (!active.initialized) {
        return { language: lang, serverName: name, status: 'starting', details: active.progress || 'Starting\u2026' };
      }
      if (!active.ready) {
        return { language: lang, serverName: name, status: 'indexing', details: active.progress || 'Importing project\u2026' };
      }
      return { language: lang, serverName: name, status: 'running', details: `PID ${active.proc.pid} \u00b7 ${path.basename(active.workspacePath)}` };
    }
    if ([...spawningServers.keys()].some((k) => k.startsWith(lang + ':'))) {
      return { language: lang, serverName: name, status: 'starting', details: 'Launching\u2026' };
    }
    if (getBootstrapStatus(lang === 'typescript' ? 'ts' : lang) === 'installing') {
      return { language: lang, serverName: name, status: 'installing', details: 'Downloading (first run)\u2026' };
    }
    if (retrying.has(lang)) return { language: lang, serverName: name, status: 'starting', details: 'Recovering from a failed start\u2026' };
    if (hibernated.has(lang)) return { language: lang, serverName: name, status: 'available', details: 'Sleeping (idle) \u2013 wakes on the next edit' };
    const err = lastErrors.get(lang);
    if (err) return { language: lang, serverName: name, status: 'failed', details: err };
    const resolved = resolveServerCommandQuick(lang, workspacePath);
    if (resolved) return { language: lang, serverName: name, status: 'available', path: resolved.binary, details: 'Starts on first use' };
    if (EXTRA_BY_LANG.has(lang) && EXTRA_BY_LANG.get(lang)!.command) {
      return { language: lang, serverName: name, status: 'not_installed', details: `'${EXTRA_BY_LANG.get(lang)!.command}' not found on PATH` };
    }
    if (EXTRA_BY_LANG.has(lang)) {
      return resolveOnPathSyncSafe('npm')
        ? { language: lang, serverName: name, status: 'available', details: 'Installs on first use (npm)' }
        : { language: lang, serverName: name, status: 'not_installed', details: 'Install Node.js (npm) to enable this server' };
    }
    if (lang === 'csharp') {
      return resolveOnPathSyncSafe('dotnet')
        ? { language: lang, serverName: name, status: 'available', details: 'csharp-ls installs on first use' }
        : { language: lang, serverName: name, status: 'not_installed', details: 'Install the .NET SDK to enable csharp-ls (fallback engine active)' };
    }
    if (lang === 'go' && resolveOnPathSyncSafe('go')) {
      return { language: lang, serverName: name, status: 'available', details: 'gopls installs on first use' };
    }
    if (lang === 'go') {
      return { language: lang, serverName: name, status: 'not_installed', details: 'Install the Go toolchain to enable gopls (fallback engine active)' };
    }
    if (lang === 'cpp') {
      return { language: lang, serverName: name, status: 'available', details: 'clangd downloads on first use' };
    }
    if (lang === 'kotlin' || lang === 'lua') return { language: lang, serverName: name, status: 'available', details: 'Downloads on first use' };
    if (lang === 'ruby') {
      return resolveOnPathSyncSafe('gem')
        ? { language: lang, serverName: name, status: 'available', details: 'solargraph installs on first use' }
        : { language: lang, serverName: name, status: 'not_installed', details: 'Install Ruby to enable Solargraph' };
    }
    if (lang === 'swift' || lang === 'dart') {
      return { language: lang, serverName: name, status: 'not_installed', details: `Install the ${lang === 'swift' ? 'Swift toolchain' : 'Dart SDK'} to enable this server` };
    }
    return { language: lang, serverName: name, status: 'not_installed' };
  });
}

export async function warmupLspServer(
  language: string,
  workspacePath: string,
  filePath?: string
): Promise<boolean> {
  try {
    const root = findProjectRoot(filePath || '', workspacePath, language);
    const state = await getOrSpawnServer(language, root);
    if (state) state.lastUsed = Date.now();      // a warm-up / focus ping counts as activity (otherwise the idle timer kills a server you are looking at)
    if (state && state.initialized && filePath && fs.existsSync(filePath)) {
      try {
        const uri = filePathToUri(filePath);
        if (!state.docs.has(uri) && fs.statSync(filePath).size <= 512 * 1024) {   // never overwrite an editor-owned buffer, never feed a server a 5MB lockfile
          const code = fs.readFileSync(filePath, 'utf-8');
          syncFile(state, uri, languageIdForLang(language, filePath), code, true);
          if (state.ready) primeServer(state);        // JDT.LS pays for its type index now, not on the first keystroke
        }
      } catch {}
    }
    return !!(state && state.initialized);
  } catch (e) {
    return false;
  }
}

/** First "entry-like" source file so the server loads the project immediately (tsserver/pyright/rust-analyzer load on first didOpen). */
function findEntryFile(root: string, exts: string[]): string | undefined {
  const preferred = ['index', 'main', 'app', 'App', 'lib', 'mod'];
  for (const dir of [path.join(root, 'src'), root]) {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { continue; }
    const matching = names.filter((n) => exts.includes(path.extname(n).toLowerCase()) && !/\.d\.ts$/.test(n));
    if (!matching.length) continue;
    const pick = matching.find((n) => preferred.includes(path.basename(n, path.extname(n)))) || matching[0];
    const full = path.join(dir, pick);
    try { if (fs.statSync(full).isFile()) return full; } catch {}
  }
  return undefined;
}

/** Any source file of the given extensions (BFS, bounded): enough to make a server load the project. */
function findAnyFile(root: string, exts: string[]): string | undefined {
  const queue: Array<[string, number]> = [[root, 0]];
  let budget = 400;
  while (queue.length && budget > 0) {
    const [dir, depth] = queue.shift()!;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (--budget <= 0) break;
      if (e.isFile() && exts.includes(path.extname(e.name).toLowerCase()) && !/\.d\.ts$/.test(e.name)) return path.join(dir, e.name);
      if (e.isDirectory() && depth < 8 && !e.name.startsWith('.') && !isExcludedDir(e.name, dir)) queue.push([path.join(dir, e.name), depth + 1]);
    }
  }
  return undefined;
}

export function detectWorkspaceLanguages(workspacePath: string): Array<{ language: string; root: string; entry?: string }> {
  const out: Array<{ language: string; root: string; entry?: string }> = [];
  if (!workspacePath || !fs.existsSync(workspacePath)) return out;
  const normWs = path.resolve(workspacePath).toLowerCase();
  if (normWs === os.homedir().toLowerCase() || normWs === resolveDesktopDir().toLowerCase() || normWs === path.parse(normWs).root.toLowerCase()) return out;

  // project roots up to 3 levels deep (monorepos: services/api/pyproject.toml must not start cold)
  const dirs = [path.resolve(workspacePath)];
  {
    const queue: Array<[string, number]> = [[dirs[0], 0]];
    while (queue.length && dirs.length < 200) {
      const [d, depth] = queue.shift()!;
      if (depth >= 3) continue;
      let ents: fs.Dirent[] = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (!e.isDirectory() || e.name.startsWith('.') || isExcludedDir(e.name, d)) continue;
        const full = path.join(d, e.name);
        dirs.push(full);
        queue.push([full, depth + 1]);
      }
    }
  }

  const seen = new Set<string>();
  const add = (language: string, root: string, exts?: string[]) => {
    const k = `${language}:${root.toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ language, root, entry: exts ? (findEntryFile(root, exts) ?? findAnyFile(root, exts)) : undefined });
  };

  for (const dir of dirs) {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { continue; }
    const has = (...f: string[]) => f.some((x) => names.includes(x));
    const some = (re: RegExp) => names.some((n) => re.test(n));
    if (has('pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', '.project')) add('java', path.resolve(workspacePath), ['.java']); // one JDT.LS per workspace
    if (has('tsconfig.json', 'jsconfig.json', 'package.json')) add('typescript', dir, ['.tsx', '.ts', '.jsx', '.js']);
    if (has('pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py')) add('python', dir, ['.py']);
    if (has('Cargo.toml')) add('rust', dir, ['.rs']);
    if (has('Gemfile')) add('ruby', dir, ['.rb']);
    if (has('composer.json')) add('php', dir, ['.php']);
    if (has('Package.swift')) add('swift', dir, ['.swift']);
    if (has('pubspec.yaml')) add('dart', dir, ['.dart']);
    if (has('go.mod')) add('go', dir, ['.go']);
    if (some(/\.(sln|csproj)$/i)) add('csharp', dir, ['.cs']);
    if (has('CMakeLists.txt', 'compile_commands.json')) add('cpp', dir, ['.cpp', '.cc', '.c', '.h']);
    if (some(/^tailwind\.config\.(?:c|m)?[jt]s$/)) add('tailwindcss', dir);
    for (const s of EXTRA_SERVERS) {
      try { if (s.detect(dir, names)) add(s.lang, s.workspaceWide ? path.resolve(workspacePath) : dir, s.exts.length ? s.exts : undefined); } catch {}
    }
    if (hasTailwindDep(dir)) add('tailwindcss', dir);          // Tailwind v4 has no config file
  }

  // Manifest-less projects: detect by what is actually on disk (shallow, bounded scan).
  const extLang: Record<string, string> = {
    '.java': 'java', '.py': 'python', '.ts': 'typescript', '.tsx': 'typescript', '.js': 'typescript', '.jsx': 'typescript',
    '.rs': 'rust', '.go': 'go', '.cs': 'csharp', '.c': 'cpp', '.cpp': 'cpp', '.h': 'cpp',
    '.html': 'html', '.css': 'css', '.scss': 'css', '.less': 'css', '.json': 'json',
    '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'shell',
    '.kt': 'kotlin', '.kts': 'kotlin', '.lua': 'lua', '.rb': 'ruby', '.php': 'php', '.swift': 'swift', '.dart': 'dart',
  };
  for (const s of EXTRA_SERVERS) for (const e of s.exts) extLang[e] ??= s.lang;     // manifest-less projects (.vue, .svelte, .prisma, .sql)
  const firstByLang = new Map<string, string>();
  const queue: Array<[string, number]> = [[path.resolve(workspacePath), 0]];
  let budget = 600;
  while (queue.length && budget > 0) {
    const [dir, depth] = queue.shift()!;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (--budget <= 0) break;
      if (e.isDirectory()) {
        if (depth < 3 && !e.name.startsWith('.') && !isExcludedDir(e.name, dir)) queue.push([path.join(dir, e.name), depth + 1]);
      } else {
        const l = extLang[path.extname(e.name).toLowerCase()];
        if (l && !firstByLang.has(l)) firstByLang.set(l, path.join(dir, e.name));
      }
    }
  }
  for (const [lang, entry] of firstByLang) {
    const r = lang === 'java' ? path.resolve(workspacePath) : findProjectRoot(entry, workspacePath, lang);
    add(lang, r);
    const item = out.find((o) => o.language === lang && o.root === r);
    if (item && !item.entry) item.entry = entry;
  }
  // requests are routed to the outermost TS root (findProjectRoot), so nested roots would just idle in memory
  const depthOf = (p: string) => p.split(/[\\/]/).length;
  const perLang = new Map<string, number>();
  return out
    .filter((o) => o.language !== 'typescript' ||
      !out.some((p) => p !== o && p.language === 'typescript' && p.root !== o.root && isInside(p.root, o.root)))
    .sort((a, b) => depthOf(a.root) - depthOf(b.root))
    .filter((o) => {                       // shallowest roots first, max 4 servers per language (each one costs RAM)
      const n = (perLang.get(o.language) ?? 0) + 1;
      perLang.set(o.language, n);
      return n <= 4;
    });
}

// ---- which servers deserve an automatic start? Only what the user really worked with, never "everything detected" ----
const NEVER_EAGER = new Set(['html', 'css', 'scss', 'less', 'json', 'yaml', 'shell', 'bash', 'tailwindcss']);
for (const s of EXTRA_SERVERS) if (s.lightweight) NEVER_EAGER.add(s.lang);
const RECENT_LANG_FILE = path.join(os.homedir(), '.jetide', 'recent-languages.json');
let recentLangCache: Record<string, string[]> | null = null;
const readRecentLangs = (): Record<string, string[]> => {
  if (recentLangCache) return recentLangCache;
  try { const v = JSON.parse(fs.readFileSync(RECENT_LANG_FILE, 'utf8')); recentLangCache = v && typeof v === 'object' ? v : {}; } catch { recentLangCache = {}; }
  return recentLangCache!;
};

export function recentLanguages(workspacePath: string): string[] {
  const v = readRecentLangs()[fsKey(workspacePath)];
  return Array.isArray(v) ? v.filter((l) => typeof l === 'string') : [];
}

/** The editor asked for a server of this language: the next start of this project boots exactly those (max 2, most recent first). */
export function noteLanguage(workspacePath: string, language: string): void {
  const lang = langKeyOf(language);
  if (!workspacePath || !lang || NEVER_EAGER.has(lang)) return;
  const all = readRecentLangs();
  const k = fsKey(workspacePath);
  const cur = all[k] ?? [];
  if (cur[0] === lang) return;
  all[k] = [lang, ...cur.filter((l) => l !== lang)].slice(0, 2);
  const keys = Object.keys(all);
  if (keys.length > 100) delete all[keys[0]];
  try { fs.mkdirSync(path.dirname(RECENT_LANG_FILE), { recursive: true }); fs.writeFileSync(RECENT_LANG_FILE, JSON.stringify(all)); } catch {}
}

/** Detects languages + prunes servers of other projects. `eager` starts ONLY the recently used languages (or the single primary one on first open). */
export function warmupWorkspace(workspacePath: string, eager = false): string[] {
  pruneServersOutside(workspacePath);
  const targets = detectWorkspaceLanguages(workspacePath);
  collectManifestChanges([path.resolve(workspacePath), ...targets.map((t) => t.root)]);   // baseline for notifyWorkspaceChanged
  if (eager) {
    const seen = new Set<string>();
    const candidates = targets.filter((t) => {            // one root per language: other roots start when a file there is opened
      const k = langKeyOf(t.language);
      if (NEVER_EAGER.has(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const recent = new Set(recentLanguages(workspacePath).map(langKeyOf));
    const hit = candidates.filter((t) => recent.has(langKeyOf(t.language)));
    for (const t of hit.length ? hit : candidates.slice(0, 1)) void warmupLspServer(t.language, t.root, t.entry).catch(() => {});
  }
  return [...new Set(targets.map((t) => t.language))];
}

export function notifyWatchedFiles(changes: Array<{ path: string; type: 1 | 2 | 3 }>): void {
  if (!changes.length) return;
  for (const c of changes) (c.type === 2 ? bumpContent : bumpStructure)();
  const payload = { changes: changes.map((c) => ({ uri: filePathToUri(c.path), type: c.type })) };
  if (changes.some((c) => c.type !== 2)) rootCache.clear();           // a marker file may have appeared / vanished
  const gone = changes.filter((c) => c.type === 3).map((c) => fsKey(c.path));
  if (gone.length) {                                                  // once, not once per server
    for (const k of [...fileDiagnostics.keys()]) {
      if (!gone.some((g) => k === g || k.startsWith(g + path.sep))) continue;
      fileDiagnostics.delete(k);
      fileServerDiags.delete(k);
      const real = diagnosticPaths.get(k) ?? k;
      diagnosticsListeners.forEach((l) => { try { l(filePathToUri(real), real, []); } catch {} });
    }
  }
  for (const state of serverMap.values()) {
    if (!state.initialized) continue;
    for (const c of changes) {
      const uri = filePathToUri(c.path);
      if (c.type === 3) {                                   // deleted / renamed-away: close the file and anything under it
        const prefix = uri.endsWith('/') ? uri : `${uri}/`;
        for (const u of [...state.docs.keys()]) {
          if (u !== uri && !u.startsWith(prefix)) continue;
          sendNotification(state, 'textDocument/didClose', { textDocument: { uri: u } });
          state.docs.delete(u);
          state.openedUris.delete(u);
        }
      } else {                                              // created OR changed on disk: refresh buffers the editor doesn't own
        const doc = state.docs.get(uri);
        if (!doc?.fromDisk) continue;
        try {
          const text = fs.readFileSync(c.path, 'utf8');
          if (text !== doc.text) {
            doc.version++;
            doc.text = text;
            sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
          }
        } catch {}
      }
    }
    sendNotification(state, 'workspace/didChangeWatchedFiles', payload);
  }
}

/** Re-read every disk-owned buffer (after git pull/checkout/merge/...). */
export function refreshDiskDocs(): void {
  bumpStructure();                                  // git pull / checkout / window focus: anything may have changed
  for (const state of serverMap.values()) {
    if (!state.initialized) continue;
    for (const [uri, doc] of state.docs) {
      if (!doc.fromDisk) continue;
      try {
        const p = uriToFilePath(uri);
        if (!fs.existsSync(p)) {
          sendNotification(state, 'textDocument/didClose', { textDocument: { uri } });
          state.docs.delete(uri);
          state.openedUris.delete(uri);
          continue;
        }
        const text = fs.readFileSync(p, 'utf8');
        if (text !== doc.text) {
          doc.version++;
          doc.text = text;
          sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
        }
      } catch {}
    }
  }
}

/** Tab closed: stop the server from trusting a stale in-memory copy. */
export function closeDocument(filePath: string): void {
  const uri = filePathToUri(filePath);
  for (const state of serverMap.values()) {
    if (!state.docs.has(uri)) continue;
    sendNotification(state, 'textDocument/didClose', { textDocument: { uri } });
    state.docs.delete(uri);
    state.openedUris.delete(uri);
  }
}

/** rust-analyzer / gopls / tsserver run their on-save checks only after textDocument/didSave. */
export function notifyDocumentSaved(filePath: string, text: string): void {
  bumpContent();
  const uri = filePathToUri(filePath);
  let open = false;
  for (const state of serverMap.values()) {
    if (!state.initialized) continue;
    const doc = state.docs.get(uri);
    if (!doc) continue;
    open = true;
    if (doc.text !== text) {
      doc.version++;
      doc.text = text;
      sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
    }
    sendNotification(state, 'textDocument/didSave', { textDocument: { uri }, text });
  }
  if (!open) notifyWatchedFiles([{ path: filePath, type: 2 }]);   // closed file saved: servers read it from disk
}

function hibernateIdle(): void {
  if (getShuttingDown()) return;
  const now = Date.now();
  const idleMinutes = getLspIdleMinutes();
  const heavy = () => [...serverMap].filter(([, s]) => s.initialized && HEAVY_LANGS.has(langKeyOf(s.language)));
  if (idleMinutes > 0) {
    for (const [key, s] of [...serverMap]) {
      if (!s.initialized || s.progressTokens.size > 0) continue;
      const lang = langKeyOf(s.language);
      // a 30 s boot is never paid while a file of that language is open in an editor tab
      if (COLD_START_LANGS.has(lang) && [...s.docs.values()].some((d) => !d.fromDisk)) continue;
      const mult = COLD_START_LANGS.has(lang) ? 6 : MID_LANGS.has(lang) ? 2 : 1;
      if (now - s.lastUsed > idleMinutes * mult * 60_000) { hibernated.add(lang); stopServer(key, s); }
    }
  }
  const maxHeavy = Number(process.env.JETIDE_LSP_MAX_HEAVY) || Math.max(2, Math.min(6, Math.floor(os.totalmem() / 2 ** 30 / 4)));
  const live = heavy().sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  while (live.length > maxHeavy && now - live[0][1].lastUsed > 5 * 60_000) { const [k, s] = live.shift()!; hibernated.add(langKeyOf(s.language)); stopServer(k, s); }
  emitStatus();
}
setInterval(hibernateIdle, 60_000).unref?.();

export function pruneServersOutside(workspacePath: string): void {
  const keep = [workspacePath, ...getKeptWorkspaces()()].filter(Boolean).map(canonicalFsPath);
  for (const [key, state] of [...serverMap]) {
    if (!keep.some((ws) => isInside(ws, state.workspacePath))) stopServer(key, state);
  }
  purgeDiagnosticsOutside(keep);
  emitStatus();
}

/** pom.xml / build.gradle saved: JDT.LS re-reads the build file and re-resolves the dependency classpath (debounced, never boots a server). */
export function updateJavaProjectConfig(workspacePath: string, filePath: string): void {
  const key = getServerKey('java', findProjectRoot(filePath, workspacePath, 'java'));
  const prev = buildSyncTimers.get(key);
  if (prev) clearTimeout(prev);
  const t = setTimeout(() => {
    buildSyncTimers.delete(key);
    const state = serverMap.get(key);
    if (!state?.initialized) return;                  // not running: it imports from the file when it starts
    sendNotification(state, 'java/projectConfigurationUpdate', { uri: filePathToUri(filePath) });
    emitStatus();
  }, 600);
  t.unref?.();
  buildSyncTimers.set(key, t);
}

/** JDK / interpreter changed in Settings: restart just those servers. */
export function restartLanguageServers(languages: string[], respawn = true): void {
  const wanted = new Set(languages.map((l) => langKeyOf(l)));
  const again: Array<{ language: string; workspacePath: string }> = [];
  for (const [key, state] of [...serverMap]) {
    if (wanted.has(langKeyOf(state.language))) {
      again.push({ language: state.language, workspacePath: state.workspacePath });
      stopServer(key, state);
    }
  }
  resetLspFailures();
  emitStatus();
  // only what was running comes back (JDK / interpreter change); everything else stays on-demand
  if (respawn) for (const r of again) setTimeout(() => { void getOrSpawnServer(r.language, r.workspacePath); }, 300);
}

/** Stops every language server and boots them again. clean=true also wipes JDT.LS' .metadata/config cache. */
export function restartAllLanguageServers(workspacePath: string, clean = false): void {
  if (clean && workspacePath) cleanBoot.add(canonicalFsPath(workspacePath));
  restartLanguageServers(LSP_LANGUAGES.map((l) => l.lang), false);
  if (workspacePath) warmupWorkspace(workspacePath, true);   // explicit "Restart" button: boot everything
}

const WATCHED_MANIFESTS = [
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.json', 'jsconfig.json',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'Cargo.toml', 'Cargo.lock',
  'go.mod', 'go.sum', 'pyproject.toml', 'requirements.txt', 'Pipfile',
];
const manifestStamp = new Map<string, number>();

function venvSitePackages(dir: string): string[] {
  const out: string[] = [];
  for (const v of ['.venv', 'venv', 'env']) {
    const win = path.join(dir, v, 'Lib', 'site-packages');
    if (fs.existsSync(win)) { out.push(win); continue; }
    try {
      for (const e of fs.readdirSync(path.join(dir, v, 'lib'))) {
        if (/^python\d/.test(e)) out.push(path.join(dir, v, 'lib', e, 'site-packages'));
      }
    } catch {}
  }
  return out;
}

function collectManifestChanges(dirs: Iterable<string>): { changes: Array<{ path: string; type: 2 }>; depsChanged: boolean; pyChanged: boolean } {
  const changes: Array<{ path: string; type: 2 }> = [];
  let depsChanged = false;
  let pyChanged = false;
  for (const d of new Set(dirs)) {
    for (const m of WATCHED_MANIFESTS) {
      const p = path.join(d, m);
      let mt = 0;
      try { mt = fs.statSync(p).mtimeMs; } catch { continue; }
      const prev = manifestStamp.get(p);
      manifestStamp.set(p, mt);
      if (prev === undefined || prev === mt) continue;       // first sighting is a baseline, not a change
      changes.push({ path: p, type: 2 });
      if (/^(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(m)) depsChanged = true;
    }
    for (const sp of venvSitePackages(d)) {                  // pip install / uninstall touches this directory
      let mt = 0;
      try { mt = fs.statSync(sp).mtimeMs; } catch { continue; }
      const prev = manifestStamp.get(sp);
      manifestStamp.set(sp, mt);
      if (prev !== undefined && prev !== mt) pyChanged = true;
    }
  }
  return { changes, depsChanged, pyChanged };
}

/**
 * A terminal command / git operation finished: servers cannot see node_modules, lockfiles or
 * `git pull` results on their own, so tell them (this is what makes new packages & types get detected).
 */
export function notifyWorkspaceChanged(workspacePath: string): void {
  refreshDiskDocs();
  const dirs = [path.resolve(workspacePath), ...[...serverMap.values()].map((s) => s.workspacePath)];
  const { changes, depsChanged, pyChanged } = collectManifestChanges(dirs);
  if (changes.length) notifyWatchedFiles(changes);
  const stale = [...(depsChanged ? ['typescript'] : []), ...(pyChanged ? ['python'] : [])];
  if (stale.length) {                                       // tsserver / pyright cache failed import resolution: restart is the reliable fix
    restartLanguageServers(stale);
    warmupWorkspace(workspacePath);
  }
}

/** "Load Maven / Gradle Changes": makes JDT.LS re-read the build file and re-resolve the dependency classpath. */
export async function reloadBuildProject(workspacePath: string, filePath: string): Promise<{ success: boolean; message: string }> {
  refreshDiskDocs();
  notifyWatchedFiles([{ path: filePath, type: 2 }]);
  const root = findProjectRoot(filePath, workspacePath, 'java');
  const state = serverMap.get(getServerKey('java', root));
  if (!state?.initialized) {
    void getOrSpawnServer('java', root);
    return { success: true, message: 'The Java language server is starting; it imports the project from the updated build file.' };
  }
  sendNotification(state, 'java/projectConfigurationUpdate', { uri: filePathToUri(filePath) });
  emitStatus();
  return { success: true, message: 'Reloading project\u2026' };
}
