import { debugStore, BpMeta } from '../store/debugStore';

let ws: WebSocket | null = null;
let lastLaunch: { file: string; ws: string } | null = null;
let queue: string[] = [];
let bpKey = '';
let bpMetaKey = '';
let watchesKey = '';
let excKey = '';
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

const pendingEval = new Map<number, (res: { result?: string; error?: string }) => void>();
let evalSeq = 1_000_000;

function connect(): WebSocket {
  if (ws && ws.readyState <= 1) return ws;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sock = new WebSocket(`${proto}//${window.location.host}/ws/debug`);
  ws = sock;
  sock.onopen = () => { for (const q of queue) sock.send(q); queue = []; };
  sock.onmessage = (e) => { try { handle(JSON.parse(e.data)); } catch {} };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    if (debugStore.get().status !== 'idle') debugStore.set((p) => ({ ...p, status: 'idle' }));
  };
  return sock;
}

function send(msg: any) {
  const s = JSON.stringify(msg);
  const w = connect();
  if (w.readyState === 1) w.send(s); else queue.push(s);
}

function persist() {
  if (!bpKey) return;
  try {
    localStorage.setItem(bpKey, JSON.stringify(debugStore.get().breakpoints));
    localStorage.setItem(bpMetaKey, JSON.stringify(debugStore.get().bpMeta));
    localStorage.setItem(watchesKey, JSON.stringify(debugStore.get().watches));
    if (excKey) localStorage.setItem(excKey, JSON.stringify(debugStore.get().exceptionFilters));
  } catch {}
}

function handle(m: any) {
  const set = debugStore.set;
  switch (m.type) {
    case 'status':
      if (m.state === 'terminated') {
        set((p) => ({ ...p, status: 'idle', frames: [], scopes: [], vars: {}, reason: '', threads: [], activeThread: null }));
        window.dispatchEvent(new CustomEvent('jetide:debug-ended'));
      } else set((p) => ({ ...p, status: m.state }));
      break;
    case 'stopped': {
      set((p) => ({ ...p, status: 'stopped', reason: m.reason || '', frames: m.frames, activeFrame: m.frames[0]?.id ?? 0, scopes: m.scopes, vars: {}, threads: m.threads || [], activeThread: m.threadId ?? null }));
      if (m.scopes[0]) send({ cmd: 'variables', ref: m.scopes[0].ref });
      const top = m.frames[0];
      if (top?.path) window.dispatchEvent(new CustomEvent('jetide:open-definition', { detail: { filePath: top.path, line: top.line, column: top.column } }));
      window.dispatchEvent(new CustomEvent('jetide:debug-stopped'));
      break;
    }
    case 'scopes':
      set((p) => ({ ...p, scopes: m.scopes, vars: {} }));
      if (m.scopes[0]) send({ cmd: 'variables', ref: m.scopes[0].ref });
      break;
    case 'variables': set((p) => ({ ...p, vars: { ...p.vars, [m.ref]: m.vars } })); break;
    case 'variableSet':
      set((p) => ({ ...p, vars: { ...p.vars, [m.ref]: (p.vars[m.ref] || []).map((v) => (v.name === m.name ? { ...v, value: m.value, ref: m.varRef || 0 } : v)) } }));
      break;
    case 'output': set((p) => ({ ...p, output: [...p.output, { category: m.category, text: m.text }].slice(-3000) })); break;
    case 'evaluate': {
      const cb = pendingEval.get(m.reqId);
      if (cb) {
        pendingEval.delete(m.reqId);
        cb({ result: m.result, error: m.error });
      }
      set((p) => ({ ...p, repl: p.repl.map((r, i) => (i === m.reqId ? { ...r, result: m.result, error: m.error } : r)) }));
      break;
    }
    case 'exceptionFilters':
      set((p) => ({
        ...p,
        exceptionAvailable: m.available || [],
        exceptionFilters: p.exceptionFilters.length ? p.exceptionFilters : (m.current || []),
      }));
      break;
    case 'error':
      set((p) => ({ ...p, output: [...p.output, { category: 'stderr', text: `${m.message}\n` }], status: p.status === 'starting' ? 'idle' : p.status }));
      break;
  }
}

export const debugClient = {
  loadBreakpoints(workspace: string) {
    const k = norm(workspace || '');
    bpKey = `jetide_breakpoints_${k}`;
    bpMetaKey = `jetide_bp_meta_${k}`;
    watchesKey = `jetide_watches_${k}`;
    excKey = `jetide_exception_filters_${k}`;
    try {
      const bps = JSON.parse(localStorage.getItem(bpKey) || '{}');
      const meta = JSON.parse(localStorage.getItem(bpMetaKey) || '{}');
      const watches = JSON.parse(localStorage.getItem(watchesKey) || '[]');
      const exc = JSON.parse(localStorage.getItem(excKey) || '[]');
      debugStore.set((p) => ({
        ...p,
        breakpoints: bps,
        bpMeta: meta,
        watches: Array.isArray(watches) ? watches : [],
        exceptionFilters: Array.isArray(exc) ? exc : [],
      }));
    } catch {}
  },

  setBreakpointLines(file: string, lines: number[]) {
    debugStore.set((p) => {
      const b = { ...p.breakpoints };
      if (lines.length) b[file] = lines; else delete b[file];
      const m = { ...p.bpMeta };
      if (!lines.length) delete m[file];
      else if (m[file]) {
        const keep = new Set(lines);
        const filtered: Record<number, BpMeta> = {};
        for (const [ln, meta] of Object.entries(m[file])) {
          if (keep.has(Number(ln))) filtered[Number(ln)] = meta;
        }
        m[file] = filtered;
      }
      return { ...p, breakpoints: b, bpMeta: m };
    });
    persist();
    if (debugStore.get().status !== 'idle') {
      send({ cmd: 'breakpoints', path: file, lines, meta: debugStore.get().bpMeta[file] || {} });
    }
  },

  setBreakpointMeta(file: string, line: number, meta: BpMeta | null) {
    debugStore.set((p) => {
      const fileMeta = { ...(p.bpMeta[file] || {}) };
      if (!meta || (!meta.condition && !meta.logMessage && !meta.hitCondition)) {
        delete fileMeta[line];
      } else {
        fileMeta[line] = meta;
      }
      const allMeta = { ...p.bpMeta };
      if (Object.keys(fileMeta).length > 0) allMeta[file] = fileMeta;
      else delete allMeta[file];
      return { ...p, bpMeta: allMeta };
    });
    persist();
    if (debugStore.get().status !== 'idle') {
      const curLines = debugStore.get().breakpoints[file] || [];
      send({ cmd: 'breakpoints', path: file, lines: curLines, meta: debugStore.get().bpMeta[file] || {} });
    }
  },

  toggleBreakpoint(file: string, line: number) {
    const key = Object.keys(debugStore.get().breakpoints).find((p) => norm(p) === norm(file)) ?? file;
    const cur = debugStore.get().breakpoints[key] ?? [];
    this.setBreakpointLines(key, cur.includes(line) ? cur.filter((l) => l !== line) : [...cur, line].sort((a, b) => a - b));
  },

  addWatch(expr: string) {
    const trimmed = expr.trim();
    if (!trimmed) return;
    debugStore.set((p) => ({
      ...p,
      watches: p.watches.includes(trimmed) ? p.watches : [...p.watches, trimmed],
    }));
    persist();
  },

  removeWatch(expr: string) {
    debugStore.set((p) => ({
      ...p,
      watches: p.watches.filter((w) => w !== expr),
    }));
    persist();
  },

  start(filePath: string, workspacePath: string) {
    if (debugStore.get().status !== 'idle') return;
    lastLaunch = { file: filePath, ws: workspacePath };
    debugStore.set((p) => ({ ...p, status: 'starting', output: [], frames: [], vars: {}, scopes: [], repl: [], threads: [], activeThread: null }));
    window.dispatchEvent(new CustomEvent('jetide:show-debug'));
    send({
      cmd: 'start',
      filePath,
      workspacePath,
      breakpoints: debugStore.get().breakpoints,
      bpMeta: debugStore.get().bpMeta,
      // null = never configured (adapter defaults); [] = the user deliberately turned everything off
      exceptionFilters: excKey && localStorage.getItem(excKey) === null ? null : debugStore.get().exceptionFilters,
    });
  },

  command(cmd: 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause' | 'stop') {
    if (debugStore.get().status === 'idle' && (ws === null || ws.readyState > 1)) return;   // never open a socket just to say "stop"
    send({ cmd });
  },

  variables(ref: number) { send({ cmd: 'variables', ref }); },
  selectThread(threadId: number) {
    debugStore.set((p) => ({ ...p, activeThread: threadId }));
    send({ cmd: 'thread', threadId });
  },
  setVariable(ref: number, name: string, value: string) { send({ cmd: 'setVariable', ref, name, value }); },
  /** After a Java save while debugging: JDT.LS compiles the file first, then the VM reloads the changed classes. */
  hotReplace() {
    if (debugStore.get().status === 'idle') return;
    setTimeout(() => { if (debugStore.get().status !== 'idle') send({ cmd: 'redefine' }); }, 1500);
  },
  restart() {
    if (!lastLaunch) return;
    const { file, ws: wsPath } = lastLaunch;
    if (debugStore.get().status === 'idle') { this.start(file, wsPath); return; }
    const off = debugStore.subscribe(() => {
      if (debugStore.get().status !== 'idle') return;
      off(); clearTimeout(guard);
      this.start(file, wsPath);
    });
    const guard = setTimeout(off, 10_000);
    send({ cmd: 'stop' });
  },
  sendInput(data: string) { send({ cmd: 'stdin', data }); },
  selectFrame(frameId: number) {
    debugStore.set((p) => ({ ...p, activeFrame: frameId }));
    send({ cmd: 'frame', frameId });
  },

  moveBreakpoints(file: string, lineMap: Array<{ oldLine: number; newLine: number }>) {
    debugStore.set((p) => {
      const b = { ...p.breakpoints };
      const m = { ...p.bpMeta };
      const curLines = b[file] || [];
      const curMeta = m[file] || {};
      const newLines: number[] = [];
      const newMeta: Record<number, BpMeta> = {};

      const map = new Map<number, number>();
      for (const item of lineMap) map.set(item.oldLine, item.newLine);

      for (const ln of curLines) {
        const nextLn = map.get(ln) ?? ln;
        if (nextLn > 0 && !newLines.includes(nextLn)) {
          newLines.push(nextLn);
          if (curMeta[ln]) newMeta[nextLn] = curMeta[ln];
        }
      }
      newLines.sort((a, b) => a - b);
      if (newLines.length) b[file] = newLines; else delete b[file];
      if (Object.keys(newMeta).length) m[file] = newMeta; else delete m[file];
      return { ...p, breakpoints: b, bpMeta: m };
    });
    persist();
    if (debugStore.get().status !== 'idle') {
      send({ cmd: 'breakpoints', path: file, lines: debugStore.get().breakpoints[file] || [], meta: debugStore.get().bpMeta[file] || {} });
    }
  },

  evaluate(expr: string) {
    const reqId = debugStore.get().repl.length;
    debugStore.set((p) => ({ ...p, repl: [...p.repl, { expr }] }));
    send({ cmd: 'evaluate', expr, frameId: debugStore.get().activeFrame, reqId });
  },

  evaluateAsync(expr: string, frameId?: number, context: 'watch' | 'hover' = 'watch'): Promise<{ result?: string; error?: string }> {
    return new Promise((resolve) => {
      const id = ++evalSeq;
      const timeout = setTimeout(() => {
        pendingEval.delete(id);
        resolve({ error: 'Evaluation timed out' });
      }, 3000);
      pendingEval.set(id, (res) => {
        clearTimeout(timeout);
        resolve(res);
      });
      const activeFrame = frameId ?? debugStore.get().activeFrame;
      send({ cmd: 'evaluate', expr, frameId: activeFrame, reqId: id, context });
    });
  },

  runToCursor(path: string, line: number) {
    if (debugStore.get().status === 'idle') return;
    send({ cmd: 'runToCursor', path, line });
  },

  setExceptionFilters(filters: string[]) {
    debugStore.set((p) => ({ ...p, exceptionFilters: filters }));
    persist();
    if (debugStore.get().status !== 'idle') send({ cmd: 'exceptionFilters', filters });
  },

  toggleExceptionFilter(filter: string) {
    const cur = debugStore.get().exceptionFilters;
    const next = cur.includes(filter) ? cur.filter((f) => f !== filter) : [...cur, filter];
    this.setExceptionFilters(next);
  },
};