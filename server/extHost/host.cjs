'use strict';
// JetIDE extension host: ONE extension per process (spawned by server/extHost.ts).
const Module = require('module');
const path = require('path');
const fs = require('fs');
const util = require('util');

const send = (m) => { try { if (process.connected) process.send(m); } catch {} };
const lim = (s, n = 4000) => { s = String(s); return s.length > n ? s.slice(0, n) + '…' : s; };
const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
for (const lvl of ['log', 'info', 'warn', 'error', 'debug']) console[lvl] = (...a) => send({ t: 'log', level: lvl, text: lim(util.format(...a)) });
const warned = new Set();
const warnOnce = (n) => { if (!warned.has(n)) { warned.add(n); send({ t: 'log', level: 'warn', text: `vscode.${n} is not supported by JetIDE yet` }); } };

// ------------------------------------------------------------------ core types
class Disposable {
  constructor(fn) { this._fn = fn; }
  dispose() { const f = this._fn; this._fn = null; try { f && f(); } catch {} }
  static from(...d) { return new Disposable(() => d.forEach((x) => x && x.dispose())); }
}
class EventEmitter {
  constructor() {
    this._l = new Set();
    this.event = (fn, thisArg, disp) => {
      const f = thisArg ? fn.bind(thisArg) : fn; this._l.add(f);
      const d = new Disposable(() => this._l.delete(f)); if (Array.isArray(disp)) disp.push(d); return d;
    };
  }
  fire(e) { for (const f of [...this._l]) { try { f(e); } catch (err) { console.error(err); } } }
  dispose() { this._l.clear(); }
}
class Position {
  constructor(l, c) { this.line = l; this.character = c; }
  isEqual(o) { return o.line === this.line && o.character === this.character; }
  isBefore(o) { return this.line < o.line || (this.line === o.line && this.character < o.character); }
}
class Range {
  constructor(a, b, c, d) { if (typeof a === 'number') { this.start = new Position(a, b); this.end = new Position(c, d); } else { this.start = a; this.end = b; } }
  get isEmpty() { return this.start.isEqual(this.end); }
}
class Uri {
  constructor(scheme, authority, p, query, fragment) { this.scheme = scheme; this.authority = authority || ''; this.path = p || ''; this.query = query || ''; this.fragment = fragment || ''; }
  static file(p) { let n = String(p).replace(/\\/g, '/'); if (!n.startsWith('/')) n = '/' + n; return new Uri('file', '', n); }
  static parse(s) { try { const u = new URL(s); return new Uri(u.protocol.slice(0, -1), u.host, decodeURIComponent(u.pathname), u.search.slice(1), u.hash.slice(1)); } catch { return Uri.file(s); } }
  static joinPath(b, ...s) { return new Uri(b.scheme, b.authority, path.posix.join(b.path, ...s)); }
  get fsPath() { let p = this.path; if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1); return process.platform === 'win32' ? p.replace(/\//g, '\\') : p; }
  with(c) { return new Uri(c.scheme ?? this.scheme, c.authority ?? this.authority, c.path ?? this.path, c.query ?? this.query, c.fragment ?? this.fragment); }
  toString() { return `${this.scheme}://${this.authority}${encodeURI(this.path)}`; }
  toJSON() { return { scheme: this.scheme, authority: this.authority, path: this.path, fsPath: this.fsPath }; }
}
class MarkdownString {
  constructor(v = '') { this.value = v; this.isTrusted = false; }
  appendMarkdown(s) { this.value += s; return this; }
  appendText(s) { this.value += String(s).replace(/[\\`*_{}[\]()#+\-.!]/g, '\\$&'); return this; }
  appendCodeblock(c, l = '') { this.value += '\n```' + l + '\n' + c + '\n```\n'; return this; }
}
class SnippetString { constructor(v = '') { this.value = v; } appendText(s) { this.value += s; return this; } }
class CompletionItem { constructor(label, kind) { this.label = label; this.kind = kind; } }
class CompletionList { constructor(items = [], isIncomplete = false) { this.items = items; this.isIncomplete = isIncomplete; } }
class Hover { constructor(contents, range) { this.contents = Array.isArray(contents) ? contents : [contents]; this.range = range; } }
class Diagnostic { constructor(range, message, severity = 0) { this.range = range; this.message = message; this.severity = severity; } }
class Location { constructor(uri, range) { this.uri = uri; this.range = range; } }
const CompletionItemKind = Object.fromEntries(['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'].map((k, i) => [k, i]));

function makeDoc(file, text, languageId) {
  const lines = text.split('\n');
  const starts = []; let o = 0; for (const l of lines) { starts.push(o); o += l.length + 1; }
  const clampL = (n) => Math.max(0, Math.min(n, lines.length - 1));
  const offsetAt = (p) => starts[clampL(p.line)] + Math.min(p.character, lines[clampL(p.line)].length);
  const positionAt = (off) => { let ln = 0; for (let i = 0; i < starts.length && starts[i] <= off; i++) ln = i; return new Position(ln, Math.min(off - starts[ln], lines[ln].length)); };
  return {
    uri: Uri.file(file), fileName: file, languageId, version: 1, isDirty: false, isUntitled: false, lineCount: lines.length, eol: 1,
    getText: (r) => (r ? text.slice(offsetAt(r.start), offsetAt(r.end)) : text),
    lineAt: (x) => { const n = clampL(typeof x === 'number' ? x : x.line); const t = lines[n]; return { lineNumber: n, text: t, range: new Range(n, 0, n, t.length), isEmptyOrWhitespace: !t.trim(), firstNonWhitespaceCharacterIndex: t.length - t.trimStart().length }; },
    offsetAt, positionAt,
    getWordRangeAtPosition: (pos, re) => {
      const t = lines[clampL(pos.line)];
      const rx = new RegExp(re ? re.source : '[\\w$]+', 'g' + ((re && re.flags) || '').replace(/[gy]/g, ''));
      for (let m; (m = rx.exec(t));) { if (!m[0]) { rx.lastIndex++; continue; } if (m.index <= pos.character && pos.character <= m.index + m[0].length) return new Range(pos.line, m.index, pos.line, m.index + m[0].length); }
      return undefined;
    },
    validatePosition: (p) => new Position(clampL(p.line), Math.min(p.character, lines[clampL(p.line)].length)),
    validateRange: (r) => r,
  };
}
const LANG_BY_EXT = { '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact', '.json': 'json', '.py': 'python', '.java': 'java', '.md': 'markdown', '.html': 'html', '.css': 'css', '.rs': 'rust', '.go': 'go', '.c': 'c', '.cpp': 'cpp', '.cs': 'csharp', '.xml': 'xml', '.yml': 'yaml', '.yaml': 'yaml' };

// ------------------------------------------------------------------ runtime state
let settings = Object.create(null);
let wsRoot = '';
let extRoot = '', extId = '';
let pid = 0;
const commands = new Map();
const providers = new Map();
const noopEvent = () => new Disposable(() => {});

// ---------------------------------------------------------------- diagnostics (batched: at most one IPC message per 100 ms)
const diagQueue = new Map();
let diagTimer = null;
function queueDiag(collection, uri, items) {
  diagQueue.set(collection + '\0' + uri, { collection, uri, items });
  if (diagTimer) return;
  diagTimer = setTimeout(() => {
    diagTimer = null;
    const all = [...diagQueue.values()]; diagQueue.clear();
    for (let i = 0; i < all.length; i += 200) send({ t: 'diagnostics', batch: all.slice(i, i + 200) });
  }, 100);
}
function createDiagnosticCollection(name) {
  const cname = lim(name || 'default', 60);
  const files = new Set();
  const api = {
    name: cname,
    set(uri, diags) {
      if (Array.isArray(uri)) { for (const [u, d] of uri) api.set(u, d); return; }
      if (!uri || !uri.fsPath) return;
      const items = (diags || []).slice(0, 500).filter((d) => d && d.range && d.range.start && d.range.end).map((d) => ({
        sl: d.range.start.line | 0, sc: d.range.start.character | 0, el: d.range.end.line | 0, ec: d.range.end.character | 0,
        message: lim(d.message, 2000), severity: d.severity | 0, source: d.source ? lim(d.source, 80) : undefined,
        code: d.code && typeof d.code === 'object' ? d.code.value : d.code,
      }));
      if (files.size < 5000) files.add(uri.fsPath);
      queueDiag(cname, uri.fsPath, items);
    },
    delete(uri) { if (uri && uri.fsPath) { files.delete(uri.fsPath); queueDiag(cname, uri.fsPath, []); } },
    clear() { for (const f of files) queueDiag(cname, f, []); files.clear(); },
    has: (u) => !!u && files.has(u.fsPath), get: () => undefined, forEach() {},
    dispose() { api.clear(); },
  };
  return api;
}

// ---------------------------------------------------------------- open documents (mirrored only when the extension asks)
const docs = new Map();
const docEv = { open: new EventEmitter(), change: new EventEmitter(), save: new EventEmitter(), close: new EventEmitter() };
let docSub = false;
const wantDocs = () => { if (!docSub) { docSub = true; send({ t: 'sub-docs' }); } };
function onDoc(m) {
  const file = String(m.uri || '').slice(0, 2000);
  if (!file) return;
  if (m.event === 'close') { const d = docs.get(file); docs.delete(file); if (d) docEv.close.fire(d); return; }
  const doc = makeDoc(file, String(m.text || '').replace(/\r\n/g, '\n'), String(m.languageId || 'plaintext'));
  doc.version = m.version | 0;
  const existed = docs.has(file);
  docs.set(file, doc);
  if (docs.size > 200) docs.delete(docs.keys().next().value);        // bounded memory
  if (m.event === 'save') docEv.save.fire(doc);
  else if (m.event === 'open' || !existed) docEv.open.fire(doc);
  else docEv.change.fire({ document: doc, contentChanges: [], reason: undefined });
}

// ---------------------------------------------------------------- webview views
const webviewProviders = new Map();                                    // viewId -> { provider, view }
class WebviewUri extends Uri {
  constructor(u) {
    const rel = path.relative(extRoot, (u && u.fsPath) || '').replace(/\\/g, '/');
    const bad = !extRoot || !rel || rel.startsWith('..') || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel);   // only files INSIDE the extension
    const url = bad ? '' : '/api/ext/webview/' + encodeURIComponent(extId) + '/' + rel.split('/').map(encodeURIComponent).join('/');
    super('https', '', url);
    this._url = url;
  }
  toString() { return this._url; }
}
function registerWebviewProvider(viewId, provider) {
  const id = lim(viewId, 100);
  webviewProviders.set(id, { provider, view: null });
  send({ t: 'register', kind: 'webview', id, languages: [], triggerCharacters: [] });
  return new Disposable(() => { webviewProviders.delete(id); send({ t: 'unregister', id }); });
}
async function openWebview(viewId) {
  const e = webviewProviders.get(viewId);
  if (!e) throw new Error('unknown view');
  if (e.view) { send({ t: 'webview-html', viewId, html: e.view.html() }); return true; }   // a reloaded window asks again
  const msg = new EventEmitter(), gone = new EventEmitter();
  let html = '';
  const webview = {
    options: {}, cspSource: "'self'",
    get html() { return html; },
    set html(v) {
      html = String(v == null ? '' : v);
      if (html.length > 2_000_000) { console.error('webview html is larger than 2 MB: ignored'); return; }
      send({ t: 'webview-html', viewId, html });
    },
    onDidReceiveMessage: msg.event,
    postMessage(m) {
      try { if (JSON.stringify(m === undefined ? null : m).length > 1_000_000) return Promise.resolve(false); } catch { return Promise.resolve(false); }
      send({ t: 'webview-post', viewId, message: plain(m) });
      return Promise.resolve(true);
    },
    asWebviewUri: (u) => new WebviewUri(u),
  };
  e.view = { msg, gone, html: () => html };
  const view = { viewType: viewId, webview, title: undefined, description: undefined, visible: true, onDidDispose: gone.event, onDidChangeVisibility: noopEvent, show() {} };
  try {
    await withTimeout(Promise.resolve(e.provider.resolveWebviewView(view, { state: undefined }, { isCancellationRequested: false, onCancellationRequested: noopEvent })), 15000, 'resolveWebviewView()');
  } catch (err) { e.view = null; throw err; }
  return true;
}
function closeWebview(viewId) {
  const e = webviewProviders.get(viewId);
  if (e && e.view) { const v = e.view; e.view = null; v.gone.fire(); }
}

function langsOf(sel) {
  const out = new Set();
  for (const s of [].concat(sel || [])) { if (typeof s === 'string') out.add(s); else if (s && typeof s.language === 'string') out.add(s.language); else out.add('*'); }
  return [...out].slice(0, 20).map((x) => String(x).slice(0, 40));
}
function registerProvider(kind, selector, impl, triggers) {
  const id = 'p' + ++pid;
  providers.set(id, { kind, impl });
  send({ t: 'register', kind, id, languages: langsOf(selector), triggerCharacters: triggers.filter((c) => typeof c === 'string' && c.length === 1).slice(0, 20) });
  return new Disposable(() => { providers.delete(id); send({ t: 'unregister', id }); });
}
const soft = (ns, obj) => new Proxy(obj, {
  get(t, p) {
    if (p in t) return t[p];
    if (typeof p !== 'string' || p === 'then') return undefined;
    if (/^on(Did|Will)/.test(p)) return noopEvent;
    return (...a) => { warnOnce(ns + '.' + p); return undefined; };
  },
});
const msg = (level) => (text) => { send({ t: 'ui', level, text: lim(typeof text === 'string' ? text : text && text.message || text, 1000) }); return Promise.resolve(undefined); };

const vscodeApi = {
  version: '1.90.0',
  Disposable, EventEmitter, Position, Range, Uri, MarkdownString, SnippetString, CompletionItem, CompletionList, Hover, CompletionItemKind,
  Diagnostic, Location,
  CodeActionKind: { Empty: '', QuickFix: 'quickfix', Refactor: 'refactor', RefactorExtract: 'refactor.extract', RefactorInline: 'refactor.inline', RefactorMove: 'refactor.move', RefactorRewrite: 'refactor.rewrite', Source: 'source', SourceOrganizeImports: 'source.organizeImports', SourceFixAll: 'source.fixAll', Notebook: 'notebook' },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
  CompletionTriggerKind: { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 },
  commands: soft('commands', {
    registerCommand(id, fn) { commands.set(String(id), fn); return new Disposable(() => commands.delete(String(id))); },
    registerTextEditorCommand(id, fn) { commands.set(String(id), fn); return new Disposable(() => commands.delete(String(id))); },
    async executeCommand(id, ...args) { const fn = commands.get(String(id)); return fn ? fn(...args) : undefined; },
    getCommands: async () => [...commands.keys()],
  }),
  window: soft('window', {
    showInformationMessage: msg('info'), showWarningMessage: msg('warn'), showErrorMessage: msg('error'),
    showQuickPick: async () => undefined, showInputBox: async () => undefined,
    setStatusBarMessage(text) { send({ t: 'ui', level: 'status', text: lim(text, 200) }); return new Disposable(() => {}); },
    createOutputChannel(name) { const w = (s) => send({ t: 'log', level: 'info', text: lim(`[${name}] ${s}`) }); return { name, append: w, appendLine: w, clear() {}, show() {}, hide() {}, dispose() {} }; },
    createStatusBarItem() { return { text: '', tooltip: '', command: undefined, show() {}, hide() {}, dispose() {} }; },
    withProgress: async (_o, task) => task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: noopEvent }),
    registerWebviewViewProvider: (id, provider) => registerWebviewProvider(id, provider),
    activeTextEditor: undefined, visibleTextEditors: [], activeTerminal: undefined, terminals: [],
  }),
  workspace: soft('workspace', {
    get workspaceFolders() { return wsRoot ? [{ uri: Uri.file(wsRoot), name: path.basename(wsRoot), index: 0 }] : undefined; },
    get rootPath() { return wsRoot || undefined; },
    get textDocuments() { wantDocs(); return [...docs.values()]; },
    onDidOpenTextDocument: (...a) => { wantDocs(); return docEv.open.event(...a); },
    onDidChangeTextDocument: (...a) => { wantDocs(); return docEv.change.event(...a); },
    onDidSaveTextDocument: (...a) => { wantDocs(); return docEv.save.event(...a); },
    onDidCloseTextDocument: (...a) => { wantDocs(); return docEv.close.event(...a); },
    getConfiguration(section) {
      const key = (k) => (section ? section + '.' + k : k);
      return { get: (k, d) => (key(k) in settings ? settings[key(k)] : d), has: (k) => key(k) in settings, update: async () => {}, inspect: () => undefined };
    },
    asRelativePath: (p) => path.relative(wsRoot, typeof p === 'string' ? p : p.fsPath).replace(/\\/g, '/'),
    async openTextDocument(x) {
      const file = typeof x === 'string' ? x : x && x.fsPath;
      if (!file) throw new Error('openTextDocument: only file paths are supported');
      const st = fs.statSync(file); if (!st.isFile() || st.size > 2_000_000) throw new Error('File too large');
      return makeDoc(file, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), LANG_BY_EXT[path.extname(file).toLowerCase()] || 'plaintext');
    },
  }),
  languages: soft('languages', {
    registerCompletionItemProvider: (sel, p, ...t) => registerProvider('completion', sel, p, t),
    registerHoverProvider: (sel, p) => registerProvider('hover', sel, p, []),
    registerDefinitionProvider: (sel, p) => registerProvider('definition', sel, p, []),
    createDiagnosticCollection,
    getLanguages: async () => [],
  }),
  env: { appName: 'JetIDE', appRoot: '', language: 'en', uriScheme: 'jetide', machineId: 'jetide', sessionId: 'jetide', openExternal: async () => false, onDidChangeTelemetryEnabled: noopEvent, isTelemetryEnabled: false, clipboard: { readText: async () => '', writeText: async () => {} } },
  extensions: {
    getExtension: (id) => {
      if (id === extId) {
        return {
          id: extId,
          extensionUri: Uri.file(extRoot),
          extensionPath: extRoot,
          isActive: true,
          packageJSON: modPkg,
          exports: undefined,
          activate: async () => {},
        };
      }
      return undefined;
    },
    all: [],
    onDidChange: noopEvent,
  },
};
const vscode = new Proxy(vscodeApi, {
  get(t, p) {
    if (p in t) return t[p];
    if (typeof p !== 'string' || p === 'then' || p === '__esModule') return undefined;
    return class Unsupported { constructor() { warnOnce(p); } };     // `new vscode.TreeItem()` & co. fail softly
  },
});
const origLoad = Module._load;
Module._load = function (request) { return request === 'vscode' ? vscode : origLoad.apply(this, arguments); };

// ------------------------------------------------------------------ persistence (Memento)
function memento(file) {
  const data = Object.create(null);                                // no prototype: a key named "__proto__" is just a key
  try { Object.assign(data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  let timer = null;
  const flush = () => { timer = null; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); } catch {} };
  return {
    keys: () => Object.keys(data), get: (k, d) => (k in data ? data[k] : d), setKeysForSync() {},
    update(k, v) { if (v === undefined) delete data[k]; else data[k] = v; if (!timer) timer = setTimeout(flush, 500); return Promise.resolve(); },
    _flush: flush,
  };
}

// ------------------------------------------------------------------ activation / requests
let mod = null, ctx = null, modPkg = {};
const withTimeout = (p, ms, what) => {
  let t;
  return Promise.race([
    p,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' timed out')), ms); }),
  ]).finally(() => clearTimeout(t));
};

const pendingSecrets = new Map();
let secretSeq = 0;
const secretRpc = (op, key, value) => new Promise((resolve, reject) => {
  const rid = 's' + (++secretSeq);
  const timer = setTimeout(() => { pendingSecrets.delete(rid); reject(new Error('secretStore timed out')); }, 10_000);
  pendingSecrets.set(rid, { resolve, reject, timer });
  send({ t: 'secret', rid, op, key: String(key), value });
});

const secretStore = () => ({
  get: (k) => secretRpc('get', k),
  store: (k, v) => secretRpc('store', k, String(v)),
  delete: (k) => secretRpc('delete', k),
  onDidChange: noopEvent,
});

async function activate(m) {
  wsRoot = typeof m.workspace === 'string' ? m.workspace : '';
  extRoot = path.resolve(String(m.extPath));
  extId = String(m.id || '');
  modPkg = m.pkg || {};
  settings = Object.assign(Object.create(null), m.settings || {});
  const ext = path.resolve(m.extPath);
  const entry = path.resolve(ext, String(m.main));
  const rel = path.relative(ext, entry);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('"main" escapes the extension folder');
  const gs = memento(path.join(m.storage, 'globalState.json'));
  const ws = memento(path.join(m.storage, 'workspaceState-' + Buffer.from(wsRoot).toString('hex').slice(0, 32) + '.json'));
  ctx = {
    subscriptions: [], extensionPath: ext, extensionUri: Uri.file(ext), extensionMode: 1,
    globalStoragePath: m.storage, globalStorageUri: Uri.file(m.storage), storagePath: undefined, storageUri: undefined,
    globalState: gs, workspaceState: ws, asAbsolutePath: (r) => path.join(ext, r),
    secrets: secretStore(),
    extension: { id: m.id, packageJSON: m.pkg, extensionPath: ext },
    environmentVariableCollection: soft('environmentVariableCollection', {}),
  };
  mod = require(entry);
  if (typeof mod.activate === 'function') await withTimeout(Promise.resolve(mod.activate(ctx)), 30_000, 'activate()');
  return true;
}

async function provide(m) {
  const p = providers.get(m.providerId);
  if (!p) throw new Error('unknown provider');
  const doc = makeDoc(String(m.uri), String(m.text), String(m.languageId));
  const pos = new Position(m.line | 0, m.character | 0);
  const token = { isCancellationRequested: false, onCancellationRequested: noopEvent };
  if (p.kind === 'completion') {
    const r = await withTimeout(Promise.resolve(p.impl.provideCompletionItems(doc, pos, token, { triggerKind: m.triggerCharacter ? 1 : 0, triggerCharacter: m.triggerCharacter })), 6000, 'completion');
    const items = Array.isArray(r) ? r : (r && r.items) || [];
    return {
      isIncomplete: !Array.isArray(r) && !!(r && r.isIncomplete),
      items: items.slice(0, 500).map((c) => ({
        label: lim(typeof c.label === 'string' ? c.label : (c.label && c.label.label) || '', 200),
        kind: c.kind, detail: c.detail ? lim(c.detail, 300) : undefined,
        documentation: c.documentation ? lim(typeof c.documentation === 'string' ? c.documentation : c.documentation.value || '', 4000) : undefined,
        insertText: c.insertText instanceof SnippetString ? c.insertText.value : typeof c.insertText === 'string' ? c.insertText : undefined,
        isSnippet: c.insertText instanceof SnippetString,
        filterText: c.filterText, sortText: c.sortText,
      })),
    };
  }
  if (p.kind === 'definition') {
    const r = await withTimeout(Promise.resolve(p.impl.provideDefinition(doc, pos, token)), 6000, 'definition');
    return [].concat(r || []).slice(0, 50).map((x) => {
      const uri = x && (x.targetUri || x.uri);
      const range = x && (x.targetSelectionRange || x.targetRange || x.range);
      if (!uri || !uri.fsPath || !range || !range.start || !range.end) return null;
      return { uri: String(uri.fsPath), range: [range.start.line | 0, range.start.character | 0, range.end.line | 0, range.end.character | 0] };
    }).filter(Boolean);
  }
  const h = await withTimeout(Promise.resolve(p.impl.provideHover(doc, pos, token)), 6000, 'hover');
  if (!h) return null;
  return { contents: [].concat(h.contents || []).slice(0, 10).map((c) => lim(typeof c === 'string' ? c : c.value || '', 8000)) };
}

async function shutdown() {
  try { if (mod && typeof mod.deactivate === 'function') await withTimeout(Promise.resolve(mod.deactivate()), 3000, 'deactivate()'); } catch {}
  if (ctx) { for (const d of ctx.subscriptions) { try { d.dispose(); } catch {} } ctx.globalState._flush(); ctx.workspaceState._flush(); }
  process.exit(0);
}

process.on('message', async (m) => {
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'secret-res') {
    const p = pendingSecrets.get(m.rid);
    if (!p) return;
    pendingSecrets.delete(m.rid);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.value);
    else p.reject(new Error(m.error || 'Secret operation failed'));
    return;
  }
  try {
    if (m.t === 'activate') send({ t: 'result', rid: m.rid, ok: true, value: await activate(m) });
    else if (m.t === 'provide') send({ t: 'result', rid: m.rid, ok: true, value: plain(await provide(m)) });
    else if (m.t === 'command') { const fn = commands.get(String(m.command)); send({ t: 'result', rid: m.rid, ok: true, value: plain(fn ? await fn(...(Array.isArray(m.args) ? m.args : [])) : null) }); }
    else if (m.t === 'webview-open') send({ t: 'result', rid: m.rid, ok: true, value: await openWebview(lim(m.viewId, 100)) });
    else if (m.t === 'webview-close') { closeWebview(lim(m.viewId, 100)); send({ t: 'result', rid: m.rid, ok: true, value: true }); }
    else if (m.t === 'webview-msg') { const e = webviewProviders.get(lim(m.viewId, 100)); if (e && e.view) e.view.msg.fire(m.message); }
    else if (m.t === 'doc') onDoc(m);
    else if (m.t === 'shutdown') await shutdown();
  } catch (e) {
    // ERR_ACCESS_DENIED carries the denied path in e.resource: show it, so the user (and I) know exactly what was blocked
    const extra = e && e.resource ? ` [${e.permission || 'permission'}: ${e.resource}]` : '';
    send({ t: 'result', rid: m.rid, ok: false, error: lim(((e && e.message) || e) + extra, 600), code: e && e.code ? String(e.code).slice(0, 40) : undefined });
  }
});
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e && e.stack || e));
const faults = [];
process.on('uncaughtException', (e) => {
  console.error('uncaughtException', (e && e.stack) || e);
  const now = Date.now();
  faults.push(now);
  while (faults.length && now - faults[0] > 10_000) faults.shift();
  if (faults.length >= 10) setTimeout(() => process.exit(1), 50);
});
process.on('disconnect', () => process.exit(0));      // the backend died: never leave orphans
