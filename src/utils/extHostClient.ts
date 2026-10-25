import { backoff } from './backoff';
import { notificationStore } from '../store/notificationStore';
import { confirmDialog } from './dialogs';
import { isSensitivePath } from './sensitive';

const VSC_KIND = ['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'];
const LANG_MAP: Record<string, string> = { typescriptreact: 'typescript', javascriptreact: 'javascript', shellscript: 'shell', jsonc: 'json' };

let workspace = '';
let abort: AbortController | null = null;
const regs = new Map<string, Array<{ dispose(): void }>>();      // "ext:providerId" -> Monaco registrations
const asked = new Set<string>();                                  // trust prompts shown this session
const activatedLangs = new Set<string>();
let modelSub: { dispose(): void } | null = null;

// ---------------------------------------------------------------- diagnostics -> Monaco markers (they also reach the Problems panel)
const SEV = [8, 4, 2, 1];                                        // VS Code Error/Warning/Info/Hint -> Monaco MarkerSeverity
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
const diagStore = new Map<string, Map<string, any[]>>();          // normalized path -> owner -> markers (re-applied when a model is created later)
const modelOf = (key: string): any => ((window as any).monaco?.editor.getModels() ?? []).find((m: any) => norm(m.uri.fsPath || m.uri.path) === key);

function setDiagnostics(ev: any) {
  const monaco = (window as any).monaco;
  if (!monaco) return;
  const key = norm(String(ev.uri));
  const owner = `ext:${ev.ext}:${ev.collection}`;
  const markers = (ev.items ?? []).map((d: any) => ({
    startLineNumber: d.sl + 1, startColumn: d.sc + 1, endLineNumber: d.el + 1, endColumn: d.ec + 1,
    severity: SEV[d.severity] ?? 8, message: d.message, source: d.source, code: d.code,
  }));
  let owners = diagStore.get(key);
  if (markers.length) {
    if (!owners) {
      if (diagStore.size >= 5000) diagStore.delete(diagStore.keys().next().value as string);   // bounded memory
      owners = new Map(); diagStore.set(key, owners);
    }
    owners.set(owner, markers);
  } else if (owners) { owners.delete(owner); if (!owners.size) diagStore.delete(key); }
  const m = modelOf(key);
  if (m) monaco.editor.setModelMarkers(m, owner, markers);
}
function applyStoredMarkers(model: any) {
  const owners = diagStore.get(norm(model.uri.fsPath || model.uri.path));
  if (owners) for (const [owner, markers] of owners) (window as any).monaco.editor.setModelMarkers(model, owner, markers);
}
function dropDiagnostics(prefix: string) {
  const monaco = (window as any).monaco;
  for (const [key, owners] of diagStore) {
    for (const o of [...owners.keys()]) {
      if (!o.startsWith(prefix)) continue;
      owners.delete(o);
      const m = monaco && modelOf(key);
      if (m) monaco.editor.setModelMarkers(m, o, []);
    }
    if (!owners.size) diagStore.delete(key);
  }
}

// ---------------------------------------------------------------- open documents -> hosts that asked for them
let docsWanted = false;
const trackers = new Map<any, () => void>();
const inWorkspace = (p: string) => !!workspace && (norm(p) + '/').startsWith(norm(workspace).replace(/\/+$/, '') + '/');
function postDoc(event: 'open' | 'change' | 'close', model: any) {
  if (!docsWanted) return;
  const p: string = model.uri.fsPath || model.uri.path;
  if (!p || !inWorkspace(p) || isSensitivePath(p) || model.getValueLength() > 1_000_000) return;
  const monaco = (window as any).monaco;
  host('doc', {
    event, uri: p, languageId: model.getLanguageId(), version: model.getVersionId(),
    text: event === 'close' ? '' : model.getValue(monaco.editor.EndOfLinePreference.LF),
  }).catch(() => {});
}
function track(model: any) {
  if (trackers.has(model)) return;
  applyStoredMarkers(model);
  postDoc('open', model);
  let t: any;
  const d1 = model.onDidChangeContent(() => { clearTimeout(t); t = setTimeout(() => postDoc('change', model), 300); });   // debounced
  const d2 = model.onWillDispose(() => { clearTimeout(t); postDoc('close', model); d1.dispose(); d2.dispose(); trackers.delete(model); });
  trackers.set(model, () => { clearTimeout(t); d1.dispose(); d2.dispose(); });
}
function untrackAll() { for (const off of trackers.values()) off(); trackers.clear(); docsWanted = false; }

// ---------------------------------------------------------------- extension commands in Monaco's F1 palette
let cmds: Array<{ ext: string; command: string; title: string; category?: string }> = [];
const actionDisposables = new WeakMap<any, Array<{ dispose(): void }>>();
let editorSub: { dispose(): void } | null = null;
function addActions(ed: any) {
  actionDisposables.get(ed)?.forEach((d) => d.dispose());
  actionDisposables.set(ed, cmds.map((c) => ed.addAction({
    id: `jetide.ext.${c.ext}.${c.command}`,
    label: `${c.category ? c.category + ': ' : ''}${c.title}`,
    run: () => { void runExtensionCommand(c.ext, c.command); },
  })));
}
async function loadCommands() {
  const monaco = (window as any).monaco;
  if (!monaco || !workspace) return;
  try {
    cmds = (await host('commands', {})).commands ?? [];
    monaco.editor.getEditors?.().forEach(addActions);
    if (!editorSub) editorSub = monaco.editor.onDidCreateEditor(addActions);
  } catch {}
}
export async function runExtensionCommand(ext: string, command: string, args: unknown[] = []): Promise<unknown> {
  try {
    await activate(`onCommand:${command}`);
    return (await host('command', { ext, command, args })).value;
  } catch (e: any) { notificationStore.notify(`✗ ${command}: ${e?.message ?? e}`, 6000); return undefined; }
}

// ---------------------------------------------------------------- webview views (rendered by HostWebview.tsx)
const webviews = new Map<string, string>();                       // viewId -> ext
const emitWv = (detail: object) => window.dispatchEvent(new CustomEvent('jetide:ext-webview', { detail }));
export const getHostWebviewExt = (viewId: string): string | null => webviews.get(viewId) ?? null;
export const activateForView = (viewId: string): Promise<void> => activate(`onView:${viewId}`).catch(() => {});
export const openHostWebview = (ext: string, viewId: string) => host('webview-open', { ext, viewId });
export const closeHostWebview = (ext: string, viewId: string) => host('webview-close', { ext, viewId });
export const postToHostWebview = (ext: string, viewId: string, message: unknown) => host('webview-message', { ext, viewId, message });

async function host(route: string, body: object, signal?: AbortSignal): Promise<any> {
  const r = await fetch(`/api/ext/host/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.success === false) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

/** Only primitive, non-secret user settings are shared with extensions. */
function userSettings(): Record<string, unknown> {
  try {
    const s = JSON.parse(localStorage.getItem('jetide_settings') || '{}');
    return Object.fromEntries(Object.entries(s).filter(([k, v]) =>
      /^[\w.-]{1,100}$/.test(k) && !/key|token|secret|pass|credential/i.test(k) && ['string', 'number', 'boolean'].includes(typeof v)));
  } catch { return {}; }
}

async function activate(event: string): Promise<void> {
  if (!workspace) return;
  const d = await host('activate', { event, workspace, settings: userSettings() });
  const pending = (d.needsTrust ?? []).filter((x: any) => !asked.has(x.id + x.version));
  let trusted = false;
  for (const x of pending) {
    asked.add(x.id + x.version);
    const ok = await confirmDialog({
      title: 'Run extension code?',
      message: `"${x.displayName}" ${x.version} by ${x.publisher || 'unknown publisher'} wants to run JavaScript on your machine with your user permissions.\n\nOnly continue if you trust this extension. Updating it will ask again.`,
      okText: 'Trust & Run', danger: true,
    });
    if (ok) { await host('trust', { id: x.id, allowSpawn: false }); trusted = true; }
  }
  if (trusted) await activate(event);
  for (const f of d.failed ?? []) {
    // The Node file sandbox blocked the extension. Offer the explicit opt-out once per session instead of failing forever.
    const isAccessDenied = f.code === 'ERR_ACCESS_DENIED' || /Access to this API has been restricted|--allow-fs/i.test(f.error);
    if (isAccessDenied && !asked.has('unrestricted:' + f.id)) {
      asked.add('unrestricted:' + f.id);
      const ok = await confirmDialog({
        title: 'Extension needs unrestricted file access',
        message: `"${f.id}" was blocked by JetIDE's file sandbox:\n\n${f.error}\n\nMany large extensions (e.g. Cline) read and write outside their own folder, which the sandbox cannot allow in a fine-grained way.\n\nAllow it to access any file your user account can? Only do this if you trust the extension. You can turn it off again in the extension's details.`,
        okText: 'Allow unrestricted access', danger: true,
      });
      if (ok) { await host('trust', { id: f.id, unrestricted: true, allowSpawn: true }); await activate(event); continue; }
    }
    notificationStore.notify(`✗ ${f.id}: ${f.error}`, 8000);
  }
}

function dropRegs(prefix: string) {
  for (const [k, v] of regs) if (k.startsWith(prefix)) { v.forEach((x) => x.dispose()); regs.delete(k); }
}

function register(ev: any) {
  if (ev.kind === 'webview') { webviews.set(ev.providerId, ev.ext); emitWv({ kind: 'registry', viewId: ev.providerId }); return; }
  const monaco = (window as any).monaco;
  if (!monaco || !['completion', 'hover', 'definition'].includes(ev.kind)) return;
  const key = `${ev.ext}:${ev.providerId}`;
  dropRegs(key);
  const ds: Array<{ dispose(): void }> = [];
  const langs: string[] = (ev.languages?.length ? ev.languages : ['*']).map((l: string) => LANG_MAP[l] ?? l);
  const ask = async (model: any, pos: any, token: any, extra: object) => {
    if (model.getValueLength() > 1_000_000) return null;
    const ac = new AbortController();
    token.onCancellationRequested(() => ac.abort());
    try {
      const d = await host('provide', {
        ext: ev.ext, kind: ev.kind, providerId: ev.providerId,
        uri: model.uri.fsPath || model.uri.path, languageId: model.getLanguageId(),
        text: model.getValue(monaco.editor.EndOfLinePreference.LF),
        line: pos.lineNumber - 1, character: pos.column - 1, ...extra,
      }, ac.signal);
      return d.value;
    } catch { return null; }
  };
  for (const lang of langs) {
    if (ev.kind === 'completion') {
      ds.push(monaco.languages.registerCompletionItemProvider(lang, {
        triggerCharacters: ev.triggerCharacters,
        async provideCompletionItems(model: any, pos: any, c: any, token: any) {
          const v = await ask(model, pos, token, { triggerCharacter: c?.triggerCharacter });
          if (!v) return { suggestions: [] };
          const w = model.getWordUntilPosition(pos);
          const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
          return {
            incomplete: !!v.isIncomplete,
            suggestions: v.items.map((it: any) => ({
              label: it.label,
              kind: monaco.languages.CompletionItemKind[VSC_KIND[it.kind] ?? 'Text'],
              detail: it.detail,
              documentation: it.documentation ? { value: it.documentation } : undefined,
              insertText: it.insertText ?? it.label,
              insertTextRules: it.isSnippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              filterText: it.filterText, sortText: it.sortText, range,
            })),
          };
        },
      }));
    } else if (ev.kind === 'hover') {
      ds.push(monaco.languages.registerHoverProvider(lang, {
        async provideHover(model: any, pos: any, token: any) {
          const v = await ask(model, pos, token, {});
          return v ? { contents: v.contents.map((value: string) => ({ value })) } : null;   // not trusted: no HTML, no command: links
        },
      }));
    } else if (ev.kind === 'definition') {
      ds.push(monaco.languages.registerDefinitionProvider(lang, {
        async provideDefinition(model: any, pos: any, token: any) {
          const v = await ask(model, pos, token, {});
          if (!Array.isArray(v)) return null;
          return v.map((l: any) => ({
            uri: monaco.Uri.file(String(l.uri)),
            range: new monaco.Range(l.range[0] + 1, l.range[1] + 1, l.range[2] + 1, l.range[3] + 1),
          }));
        },
      }));
    }
  }
  regs.set(key, ds);
}

function onEvent(ev: any) {
  switch (ev?.type) {
    case 'message': notificationStore.notify(`${ev.level === 'error' ? '✗ ' : ''}${ev.ext}: ${ev.text}`, 6000); break;
    case 'log': console.debug(`[ext ${ev.ext}]`, ev.text); break;
    case 'register': register(ev); break;
    case 'unregister':
      dropRegs(`${ev.ext}:${ev.providerId}`);
      if (webviews.get(ev.providerId) === ev.ext) { webviews.delete(ev.providerId); emitWv({ kind: 'registry', viewId: ev.providerId }); }
      break;
    case 'host-exit':
      dropRegs(ev.ext + ':');
      dropDiagnostics(`ext:${ev.ext}:`);
      for (const [id, e] of [...webviews]) if (e === ev.ext) { webviews.delete(id); emitWv({ kind: 'registry', viewId: id }); }
      break;
    case 'diagnostics': setDiagnostics(ev); break;
    case 'docs-wanted':
      docsWanted = true;                                           // (re)send everything that is open: also after a host restart
      ((window as any).monaco?.editor.getModels() ?? []).forEach((m: any) => postDoc('open', m));
      break;
    case 'webview-html': emitWv({ kind: 'html', ext: ev.ext, viewId: ev.viewId, html: ev.html }); break;
    case 'webview-post': emitWv({ kind: 'post', ext: ev.ext, viewId: ev.viewId, message: ev.message }); break;
  }
}

async function listen(signal: AbortSignal) {
  for (let attempt = 0; !signal.aborted; attempt++) {
    try {
      const r = await fetch('/api/ext/host/events', { signal });
      if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
      attempt = 0;
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n'); buf = lines.pop() ?? '';
        for (const l of lines) if (l.startsWith('data:')) { try { onEvent(JSON.parse(l.slice(5))); } catch {} }
      }
    } catch { if (signal.aborted) return; }
    await new Promise((r) => setTimeout(r, backoff(attempt)));
  }
}

export function stopExtensionHost() {
  abort?.abort(); abort = null;
  modelSub?.dispose(); modelSub = null;
  editorSub?.dispose(); editorSub = null;
  untrackAll(); dropDiagnostics('ext:'); cmds = [];
  for (const id of [...webviews.keys()]) { webviews.delete(id); emitWv({ kind: 'registry', viewId: id }); }
  for (const k of [...regs.keys()]) dropRegs(k);
  activatedLangs.clear();
  workspace = '';
}

export async function startExtensionHost(ws: string): Promise<void> {
  stopExtensionHost();
  if (!ws) return;
  workspace = ws;
  const ac = (abort = new AbortController());
  void listen(ac.signal);
  try { await activate('*'); } catch (e: any) { console.warn('[ext host]', e?.message); }
  const monaco = (window as any).monaco;
  if (!monaco || ac.signal.aborted) return;
  const lazy = (m: any) => {                                     // onLanguage:x activation, once per language
    const lang = m.getLanguageId();
    if (activatedLangs.has(lang)) return;
    activatedLangs.add(lang);
    void activate(`onLanguage:${lang}`).catch(() => {});
  };
  const both = (m: any) => { lazy(m); track(m); };
  monaco.editor.getModels().forEach(both);
  modelSub = monaco.editor.onDidCreateModel(both);
  void loadCommands();
}

/** After an install / uninstall / update. */
export const reactivateExtensionHost = () => (workspace ? activate('*').catch(() => {}).then(() => loadCommands()) : Promise.resolve());
