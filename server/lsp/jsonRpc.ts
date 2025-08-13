import { ChildProcess, execFileSync, execFile } from 'child_process';
import * as path from 'path';
import { BoundedMap } from '../platform/boundedMap';
import {
  IS_WIN,
  REQUEST_TIMEOUT_MS,
  SEMANTIC_LEGEND,
  SEMANTIC_ALIASES,
  type ServerState,
} from './types';
import { langKeyOf } from './registry';

// ==========================================
// 5. JSON-RPC MESSAGE ENCODING & PARSING
// ==========================================

export function encodeMessage(msg: object): Buffer {
  const json = JSON.stringify(msg);
  const header = `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n`;
  return Buffer.from(header + json, 'utf8');
}

export function parseMessagesFromBuffer(buf: Buffer): [any[], Buffer] {
  const messages: any[] = [];
  let current = buf;

  while (true) {
    const headerEnd = current.indexOf('\r\n\r\n');
    if (headerEnd === -1) break;

    const header = current.subarray(0, headerEnd).toString('utf8');
    const clMatch = header.match(/Content-Length:\s*(\d+)/i);
    if (!clMatch) {
      current = current.subarray(headerEnd + 4);
      continue;
    }

    const contentLength = parseInt(clMatch[1], 10);
    const bodyStart = headerEnd + 4;
    if (current.length < bodyStart + contentLength) break;

    const bodyBuffer = current.subarray(bodyStart, bodyStart + contentLength);
    try {
      const parsed = JSON.parse(bodyBuffer.toString('utf8'));
      messages.push(parsed);
    } catch {}

    current = current.subarray(bodyStart + contentLength);
  }

  return [messages, current];
}

// ----------------------------------------------------------------------------
// Process-tree teardown. On Windows a Java LSP is spawned inside a cmd.exe
// wrapper when we use `shell: true`, so `proc.kill('SIGTERM')` only kills the
// wrapper and leaks the JVM. taskkill /T walks the whole tree.
// ----------------------------------------------------------------------------
export function killTree(proc: ChildProcess) {
  if (!proc.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {}
}

export function killPidTree(pid: number): void {
  try {
    if (IS_WIN) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  } catch {}
}

export function pidIsJdtls(pid: number, dataDir: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (IS_WIN) {
      const needle = dataDir.replace(/'/g, "''").replace(/([\[\]])/g, '`$1');
      execFile('powershell', ['-NoProfile', '-Command',
        `try { (Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine } catch {}`],
        { windowsHide: true, timeout: 4000 }, (e, so) => {
          if (!e && so && so.includes(dataDir)) return resolve(true);
          execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 4000 }, (e2, so2) => resolve(!e2 && /java/i.test(String(so2))));
        });
    } else {
      execFile('ps', ['-p', String(pid), '-o', 'command='], { timeout: 3000 }, (e, so) => resolve(!e && String(so).includes(dataDir)));
    }
  });
}

// Kill java.exe processes still holding a specific JDT.LS data dir (e.g. after a
// Vite restart orphaned them, leaving a stale .lock and exit code 13 next boot).
export function killOrphanedJdtls(dataDir: string): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const needle = dataDir.replace(/'/g, "''").replace(/([\[\]])/g, '`$1');
      execFile('powershell', ['-NoProfile', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'java*' -and $_.CommandLine -like '*${needle}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
        { windowsHide: true, timeout: 8000 }, () => resolve());
    } else {
      execFile('pkill', ['-f', dataDir], { timeout: 3000 }, () => resolve());
    }
  });
}

/** Resolves true when the binary actually starts (rejects rustup proxy shims with a missing component, broken installs...). */
export function runsOk(bin: string, args: string[] = ['--version']): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true, timeout: 8000 }, (err) => resolve(!err));
  });
}

// ---- adaptive timeouts: p95 of the last 40 answers per (language, method), x2.5, clamped to [0.5x, 3x] of the caller's budget ----
const NO_TUNE = new Set(['initialize', 'shutdown', 'workspace/executeCommand', 'java/classFileContents']);
const latency = new BoundedMap<string, number[]>(200);
const latKey = (s: ServerState, m: string) => `${langKeyOf(s.language)}|${m}`;

export function recordLatency(state: ServerState, method: string, ms: number): void {
  if (NO_TUNE.has(method) || !state.ready) return;        // a cold / importing server would poison the estimate
  const k = latKey(state, method);
  const a = latency.get(k) ?? [];
  a.push(ms);
  if (a.length > 40) a.shift();
  latency.set(k, a);
}

function tunedTimeout(state: ServerState, method: string, base: number): number {
  const a = latency.get(latKey(state, method));
  if (NO_TUNE.has(method) || !state.ready || !a || a.length < 8) return base;
  const sorted = [...a].sort((x, y) => x - y);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  return Math.round(Math.min(base * 3, Math.max(base * 0.5, p95 * 2.5, 800)));
}

export function sendRequest(
  state: ServerState,
  method: string,
  params: object,
  timeoutMs = REQUEST_TIMEOUT_MS,
  outId?: { id: number }
): Promise<any> {
  return new Promise((resolve) => {
    const id = state.msgId++;
    state.lastUsed = Date.now();
    if (outId) outId.id = id;
    const msg = { jsonrpc: '2.0', id, method, params };
    const limit = tunedTimeout(state, method, timeoutMs);

    const timer = setTimeout(() => {
      state.pendingRequests.delete(id);
      recordLatency(state, method, limit * 1.5);             // a timeout is evidence the budget was too small
      resolve(null);
    }, limit);

    state.pendingRequests.set(id, {
      resolve,
      reject: () => {
        clearTimeout(timer);
        resolve(null);
      },
      timer,
      method,
      t0: Date.now(),
    });

    try {
      state.proc.stdin!.write(encodeMessage(msg));
    } catch {
      clearTimeout(timer);
      state.pendingRequests.delete(id);
      resolve(null);
    }
  });
}

export function cancelServerRequest(state: ServerState, id: number): void {
  try {
    state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } }));
  } catch {}
  const pending = state.pendingRequests.get(id);
  if (pending) {
    clearTimeout(pending.timer);
    state.pendingRequests.delete(id);
    pending.resolve(null);
  }
}

export function sendNotification(state: ServerState, method: string, params: object): void {
  try {
    state.proc.stdin!.write(encodeMessage({ jsonrpc: '2.0', method, params }));
  } catch {}
}

export function syncFile(state: ServerState, uri: string, languageId: string, code: string, fromDisk = false): boolean {
  if (!fromDisk) state.lastUsed = Date.now();
  const doc = state.docs.get(uri);
  if (!state.openedUris.has(uri) || !doc) {
    state.docs.set(uri, { version: 1, text: code, fromDisk });
    sendNotification(state, 'textDocument/didOpen', {
      textDocument: { uri, languageId, version: 1, text: code },
    });
    state.openedUris.add(uri);
    return true;
  }
  if (!fromDisk) doc.fromDisk = false;      // an editor owns this buffer now
  if (doc.text === code) return false;      // hover/definition/etc. no longer force a re-parse    // hover/definition/etc. no longer force a re-parse
  sendChange(state, uri, doc, code);
  return true;
}

function posAt(text: string, off: number): { line: number; character: number } {
  let line = 0, last = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < off; i = text.indexOf('\n', i + 1)) { line++; last = i + 1; }
  return { line, character: off - last };
}

/** Sends a minimal range edit (common prefix/suffix) for big documents instead of re-sending the whole file. */
function sendChange(state: ServerState, uri: string, doc: { version: number; text: string }, text: string): void {
  const old = doc.text;
  doc.version++;
  doc.text = text;
  let changes: any[] = [{ text }];
  if (state.incremental && old.length > 4_000) {
    const max = Math.min(old.length, text.length);
    let pre = 0;
    while (pre < max && old.charCodeAt(pre) === text.charCodeAt(pre)) pre++;
    if (pre > 0 && old[pre - 1] === '\r') pre--;                         // never split a CRLF
    let suf = 0;
    while (suf < max - pre && old.charCodeAt(old.length - 1 - suf) === text.charCodeAt(text.length - 1 - suf)) suf++;
    if (suf > 0 && old[old.length - suf] === '\n' && old[old.length - suf - 1] === '\r') suf--;
    changes = [{
      range: { start: posAt(old, pre), end: posAt(old, old.length - suf) },
      text: text.slice(pre, text.length - suf),
    }];
  }
  sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: changes });
}

export function mapLspKind(lspKind: number): number {
  switch (lspKind) {
    case 1: return 18;  // Text (Monaco Text = 18)
    case 2: return 0;   // Method (Monaco Method = 0)
    case 3: return 1;   // Function (Monaco Function = 1)
    case 4: return 2;   // Constructor (Monaco Constructor = 2)
    case 5: return 3;   // Field (Monaco Field = 3)
    case 6: return 4;   // Variable (Monaco Variable = 4)
    case 7: return 5;   // Class (Monaco Class = 5)
    case 8: return 7;   // Interface (Monaco Interface = 7)
    case 9: return 8;   // Module (Monaco Module = 8)
    case 10: return 9;  // Property (Monaco Property = 9)
    case 11: return 12; // Unit (Monaco Unit = 12)
    case 12: return 13; // Value (Monaco Value = 13)
    case 13: return 15; // Enum (Monaco Enum = 15)
    case 14: return 17; // Keyword (Monaco Keyword = 17)
    case 15: return 27; // Snippet (Monaco Snippet = 27)
    case 16: return 19; // Color (Monaco Color = 19)
    case 17: return 20; // File (Monaco File = 20)
    case 18: return 21; // Reference (Monaco Reference = 21)
    case 19: return 23; // Folder (Monaco Folder = 23)
    case 20: return 16; // EnumMember (Monaco EnumMember = 16)
    case 21: return 14; // Constant (Monaco Constant = 14)
    case 22: return 6;  // Struct (Monaco Struct = 6)
    case 23: return 10; // Event (Monaco Event = 10)
    case 24: return 11; // Operator (Monaco Operator = 11)
    case 25: return 24; // TypeParameter (Monaco TypeParameter = 24)
    default: return 4;
  }
}

/** Re-encodes a server's relative semantic tokens onto SEMANTIC_LEGEND. Tokens with no canonical type are dropped (Monarch colours them). */
export function remapSemanticTokens(data: number[], legend: { tokenTypes: string[]; tokenModifiers: string[] }): number[] {
  const canon = (n: string) => SEMANTIC_ALIASES[n] ?? n;
  const typeMap = legend.tokenTypes.map((n) => SEMANTIC_LEGEND.tokenTypes.indexOf(canon(n)));
  const modMap = legend.tokenModifiers.map((n) => SEMANTIC_LEGEND.tokenModifiers.indexOf(n));
  const out: number[] = [];
  let line = 0, ch = 0, prevLine = 0, prevCh = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i];
    ch = data[i] === 0 ? ch + data[i + 1] : data[i + 1];
    const t = typeMap[data[i + 3]];
    if (t === undefined || t < 0) continue;
    let mods = 0;
    for (let b = 0; b < modMap.length; b++) if ((data[i + 4] & (1 << b)) && modMap[b] >= 0) mods |= 1 << modMap[b];
    out.push(line - prevLine, line === prevLine ? ch - prevCh : ch, data[i + 2], t, mods);
    prevLine = line; prevCh = ch;
  }
  return out;
}

/** Normalise a WorkspaceEdit (changes OR documentChanges) into { uri: TextEdit[] }. */
export function workspaceEditToChanges(edit: any): Record<string, any[]> | undefined {
  if (!edit) return undefined;
  const out: Record<string, any[]> = {};
  if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) (out[uri] ||= []).push(...(edits as any[]));
  }
  if (Array.isArray(edit.documentChanges)) {
    for (const dc of edit.documentChanges) {
      if (dc?.textDocument?.uri && Array.isArray(dc.edits)) {
        (out[dc.textDocument.uri] ||= []).push(...dc.edits.map((e: any) => e.textEdit ?? e));
      }
    }
  }
  return Object.keys(out).length ? out : undefined;
}
