import React, { useState, useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { useIDE } from '../../context/IDEContext';
import { Trash2, Plus, X, Terminal as TermIcon, ChevronDown, ChevronUp } from 'lucide-react';
import { waitForBackend } from '../../utils/backend';
import { getTerminalTheme } from '../../theme/themeManager';
import { findLinks, openLocation, openUrl } from '../../utils/linkify';
import { readStoredSettings } from '../../utils/editorSettings';

export type TerminalShellType = string;
let shellLabels: Record<string, string> = {};
export function getShellTitle(shell: string): string {
  return shellLabels[shell] || shell;
}

interface TerminalTab {
  id: string;
  name: string;
  shell: TerminalShellType;
  cwd?: string;
}

interface TerminalSessionProps {
  id: string;
  isActive: boolean;
  workspacePath: string;
  shell: TerminalShellType;
  cwd?: string;
  registerClearHandler: (id: string, fn: () => void) => void;
  unregisterClearHandler: (id: string) => void;
  onBusy?: (id: string, busy: boolean) => void;
}

const WORD_SEPARATORS = new Set(" \t/\\.-_:=+,!@#$%^&*()[]{};:'\"<>?`~");

function findWordLeft(text: string, index: number): number {
  if (index <= 0) return 0;
  let i = index - 1;
  // Skip separator characters if cursor is on/after them
  if (WORD_SEPARATORS.has(text[i])) {
    while (i >= 0 && WORD_SEPARATORS.has(text[i])) i--;
  }
  // Then skip word characters until next separator
  while (i >= 0 && !WORD_SEPARATORS.has(text[i])) i--;
  return i + 1;
}

function findWordRight(text: string, index: number): number {
  if (index >= text.length) return text.length;
  let i = index;
  // If at word characters, skip to separator
  if (!WORD_SEPARATORS.has(text[i])) {
    while (i < text.length && !WORD_SEPARATORS.has(text[i])) i++;
  }
  // Then skip separators
  while (i < text.length && WORD_SEPARATORS.has(text[i])) i++;
  return i;
}

const DEFAULT_TERM_FONT = '"JetBrains Mono", Consolas, monospace';
function termFont(): { fontFamily: string; fontSize: number } {
  const s = readStoredSettings();
  const size = parseFloat(s.terminalFontSize) || parseFloat(s.fontSize) || 12.5;
  const family =
    (typeof s.terminalFontFamily === 'string' && s.terminalFontFamily.trim()) ||
    (typeof s.fontFamily === 'string' && s.fontFamily.trim()) || DEFAULT_TERM_FONT;
  return { fontFamily: family, fontSize: Math.min(40, Math.max(8, size)) };
}

/** Applies Settings changes to a live terminal (the font must be loaded before xterm re-measures, or the cursor drifts). */
function useTerminalFont(termRef: React.MutableRefObject<Terminal | null>, fitRef: React.MutableRefObject<FitAddon | null>) {
  useEffect(() => {
    const apply = async () => {
      const f = termFont();
      try { await document.fonts?.load(`${f.fontSize}px ${f.fontFamily.split(',')[0].trim()}`); } catch {}
      const t = termRef.current;
      if (!t) return;
      t.options.fontFamily = f.fontFamily;
      t.options.fontSize = f.fontSize;
      try { fitRef.current?.fit(); } catch {}
    };
    window.addEventListener('jetide:settings-changed', apply);
    return () => window.removeEventListener('jetide:settings-changed', apply);
  }, [termRef, fitRef]);
}

function attachLinks(term: Terminal, cwd: string): void {
  term.registerLinkProvider({
    provideLinks(y, cb) {
      const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
      if (!text) { cb(undefined); return; }
      cb(findLinks(text).map((l) => ({
        range: { start: { x: l.index + 1, y }, end: { x: l.index + l.length, y } },
        text: text.slice(l.index, l.index + l.length),
        activate: (ev: MouseEvent) => {
          if (!(ev.ctrlKey || ev.metaKey)) return;
          if (l.url) openUrl(l.url); else openLocation(l.file!, l.line!, l.col!, cwd);
        },
      })));
    },
  });
}

const TerminalSession: React.FC<TerminalSessionProps> = ({
  id,
  isActive,
  workspacePath,
  shell,
  cwd,
  registerClearHandler,
  unregisterClearHandler,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const initialWorkspaceRef = useRef(workspacePath);
  useTerminalFont(termRef, fitRef);

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new Terminal({
      theme: getTerminalTheme(),
      ...termFont(),
      lineHeight: 1.3,
      cursorBlink: true,
      convertEol: true,
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    term.options.theme = getTerminalTheme();
    const linkCwd = cwd || initialWorkspaceRef.current || '';
    attachLinks(term, linkCwd);

    termRef.current = term;
    fitRef.current = fitAddon;

    // Terminal State Machine
    let currentCwd = cwd || initialWorkspaceRef.current || '';      // the server answers `init` with the real default cwd
    let isRunning = false;
    let inputBuffer = '';
    let cursorIndex = 0;
    const history: string[] = [];
    let historyIndex = -1;
    let lastCommandMayTouchRepo = false;
    let runLine = '';   // line being typed while a command runs (no PTY on the backend, so we echo + line-buffer locally)

    const getPrompt = () => {
      if (['bash', 'zsh', 'sh', 'fish'].includes(shell)) {
        const bashCwd = currentCwd.replace(/^[a-zA-Z]:/, (m) => '/' + m[0].toLowerCase()).replace(/\\/g, '/');
        return `\x1b[38;2;89;168;105mbash \x1b[38;2;53;116;240m${bashCwd}\x1b[0m$ `;
      }
      if (shell === 'cmd') {
        return `\x1b[38;2;53;116;240m${currentCwd}\x1b[0m> `;
      }
      if (shell === 'wsl') {
        return `\x1b[38;2;197;134;192mwsl \x1b[38;2;53;116;240m${currentCwd}\x1b[0m$ `;
      }
      if (shell === 'node') {
        return `\x1b[38;2;89;168;105mnode \x1b[0m> `;
      }
      return `\x1b[38;2;89;168;105mPS \x1b[38;2;53;116;240m${currentCwd}\x1b[0m> `;
    };

    const redrawLine = () => {
      const prompt = getPrompt();
      const back = inputBuffer.length - cursorIndex;
      const moveLeft = back > 0 ? `\x1b[${back}D` : '';
      term.write(`\r\x1b[2K${prompt}${inputBuffer}${moveLeft}`);
    };

    // Connect to backend WebSocket
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams();
    if (currentCwd) params.set('cwd', currentCwd);
    params.set('shell', shell);
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/terminal?${params.toString()}`);
    wsRef.current = ws;

    // The server already sends `init` on connect; asking again printed the banner + prompt twice.
    ws.onopen = () => {};
    ws.onclose = () => {
      isRunning = false;
      term.write('\r\n\x1b[38;2;219;88;96m[connection to backend lost - close and reopen this terminal]\x1b[0m\r\n');
    };

    let lastCharWasNewline = true;
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === 'init') {
          if (msg.cwd) currentCwd = msg.cwd;
          const shellTitle = getShellTitle(shell);
          term.write(`\x1b[38;2;122;126;133mJetIDE Integrated Terminal [${shellTitle}]\x1b[0m\r\n`);
          term.write(getPrompt());
          lastCharWasNewline = true;
        } else if (msg.type === 'stdout') {
          lastCharWasNewline = msg.data.endsWith('\n') || msg.data.endsWith('\r');
          term.write(msg.data.replace(/\r?\n/g, '\r\n'));
        } else if (msg.type === 'stderr') {
          lastCharWasNewline = msg.data.endsWith('\n') || msg.data.endsWith('\r');
          term.write(`\x1b[38;2;219;88;96m${msg.data.replace(/\r?\n/g, '\r\n')}\x1b[0m`);
        } else if (msg.type === 'clear') {
          term.clear();
          term.write('\x1b[2J\x1b[H\x1b[3J');
          lastCharWasNewline = true;
        } else if (msg.type === 'exit') {
          isRunning = false;
          if (msg.cwd) currentCwd = msg.cwd;
          inputBuffer = '';
          cursorIndex = 0;
          historyIndex = -1;
          const prefix = lastCharWasNewline ? '' : '\r\n';
          term.write(prefix + getPrompt());
          lastCharWasNewline = true;

          // Terminal exit hook: a git/build/file command just finished, so sync the
          // working tree + Git status exactly once (no background polling anywhere).
          if (lastCommandMayTouchRepo) {
            lastCommandMayTouchRepo = false;
            window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
          }
        } else if (msg.type === 'complete') {
          if (Array.isArray(msg.matches) && msg.matches.length > 0) {
            if (msg.matches.length === 1) {
              const match = msg.matches[0];
              const parts = inputBuffer.split(' ');
              parts[parts.length - 1] = match;
              inputBuffer = parts.join(' ');
              cursorIndex = inputBuffer.length;
              redrawLine();
            } else {
              term.write('\r\n' + msg.matches.join('   ') + '\r\n');
              redrawLine();
            }
          }
        }
      } catch {
        term.write(event.data);
      }
    };

    // Keyboard & Shortcut Interceptor
    const keyDisposable = term.onKey(({ key, domEvent }) => {
      const ctrl = domEvent.ctrlKey || domEvent.metaKey;

      if (ctrl && (domEvent.key === 'c' || domEvent.key === 'C') && term.hasSelection()) {
        domEvent.preventDefault();
        navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
        return;
      }

      // 1. If command is currently running:
      if (isRunning) {
        if (ctrl && (domEvent.key === 'c' || domEvent.key === 'C')) {
          domEvent.preventDefault();
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'interrupt' }));
          }
          term.write('^C\r\n');
          return;
        }

        if (domEvent.key === 'Enter') {
          term.write('\r\n');
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'stdin', data: runLine + '\n' }));
          runLine = '';
          return;
        }
        if (domEvent.key === 'Backspace') {
          if (runLine.length > 0) { runLine = runLine.slice(0, -1); term.write('\b \b'); }
          return;
        }
        if (key.length === 1 && !ctrl && !domEvent.altKey) {
          runLine += key;
          term.write(key);
        }
        return;
      }

      // 2. Idle at Prompt (Interactive Line Editing & Shortcuts):

      // Ctrl + C: Clear current line buffer and restart prompt
      if (ctrl && (domEvent.key === 'c' || domEvent.key === 'C')) {
        domEvent.preventDefault();
        term.write('^C\r\n');
        inputBuffer = '';
        cursorIndex = 0;
        historyIndex = -1;
        term.write(getPrompt());
        return;
      }

      // Ctrl + L: Clear screen
      if (ctrl && (domEvent.key === 'l' || domEvent.key === 'L')) {
        domEvent.preventDefault();
        term.clear();
        term.write('\x1b[2J\x1b[H\x1b[3J');
        redrawLine();
        return;
      }

      // Ctrl + Left Arrow: Jump one word to the left
      if (ctrl && (domEvent.key === 'ArrowLeft' || domEvent.code === 'ArrowLeft')) {
        domEvent.preventDefault();
        cursorIndex = findWordLeft(inputBuffer, cursorIndex);
        redrawLine();
        return;
      }

      // Ctrl + Right Arrow: Jump one word to the right
      if (ctrl && (domEvent.key === 'ArrowRight' || domEvent.code === 'ArrowRight')) {
        domEvent.preventDefault();
        cursorIndex = findWordRight(inputBuffer, cursorIndex);
        redrawLine();
        return;
      }

      // Ctrl + Backspace or Ctrl + W: Delete word backward
      if (ctrl && (domEvent.key === 'Backspace' || domEvent.code === 'Backspace' || domEvent.key === 'w' || domEvent.key === 'W')) {
        domEvent.preventDefault();
        const target = findWordLeft(inputBuffer, cursorIndex);
        inputBuffer = inputBuffer.slice(0, target) + inputBuffer.slice(cursorIndex);
        cursorIndex = target;
        redrawLine();
        return;
      }

      // Ctrl + Delete: Delete word forward
      if (ctrl && (domEvent.key === 'Delete' || domEvent.code === 'Delete')) {
        domEvent.preventDefault();
        const target = findWordRight(inputBuffer, cursorIndex);
        inputBuffer = inputBuffer.slice(0, cursorIndex) + inputBuffer.slice(target);
        redrawLine();
        return;
      }

      // Home or Ctrl + A: Jump to beginning of input line
      if (domEvent.key === 'Home' || (ctrl && (domEvent.key === 'a' || domEvent.key === 'A'))) {
        domEvent.preventDefault();
        cursorIndex = 0;
        redrawLine();
        return;
      }

      // End or Ctrl + E: Jump to end of input line
      if (domEvent.key === 'End' || (ctrl && (domEvent.key === 'e' || domEvent.key === 'E'))) {
        domEvent.preventDefault();
        cursorIndex = inputBuffer.length;
        redrawLine();
        return;
      }

      // Left Arrow: Move cursor 1 char left
      if (domEvent.key === 'ArrowLeft') {
        domEvent.preventDefault();
        if (cursorIndex > 0) {
          cursorIndex--;
          term.write('\x1b[D');
        }
        return;
      }

      // Right Arrow: Move cursor 1 char right
      if (domEvent.key === 'ArrowRight') {
        domEvent.preventDefault();
        if (cursorIndex < inputBuffer.length) {
          cursorIndex++;
          term.write('\x1b[C');
        }
        return;
      }

      // Up Arrow: History backward
      if (domEvent.key === 'ArrowUp') {
        domEvent.preventDefault();
        if (history.length === 0) return;
        if (historyIndex === -1) {
          historyIndex = history.length - 1;
        } else if (historyIndex > 0) {
          historyIndex--;
        }
        inputBuffer = history[historyIndex] || '';
        cursorIndex = inputBuffer.length;
        redrawLine();
        return;
      }

      // Down Arrow: History forward
      if (domEvent.key === 'ArrowDown') {
        domEvent.preventDefault();
        if (historyIndex === -1) return;
        if (historyIndex < history.length - 1) {
          historyIndex++;
          inputBuffer = history[historyIndex] || '';
          cursorIndex = inputBuffer.length;
          redrawLine();
        } else {
          historyIndex = -1;
          inputBuffer = '';
          cursorIndex = 0;
          redrawLine();
        }
        return;
      }

      // Backspace: Delete character before cursor
      if (domEvent.key === 'Backspace') {
        domEvent.preventDefault();
        if (cursorIndex > 0) {
          inputBuffer = inputBuffer.slice(0, cursorIndex - 1) + inputBuffer.slice(cursorIndex);
          cursorIndex--;
          redrawLine();
        }
        return;
      }

      // Delete: Delete character at cursor
      if (domEvent.key === 'Delete') {
        domEvent.preventDefault();
        if (cursorIndex < inputBuffer.length) {
          inputBuffer = inputBuffer.slice(0, cursorIndex) + inputBuffer.slice(cursorIndex + 1);
          redrawLine();
        }
        return;
      }

      // Tab: Autocomplete filename or path
      if (domEvent.key === 'Tab') {
        domEvent.preventDefault();
        const words = inputBuffer.split(/\s+/);
        const lastWord = words[words.length - 1] || '';
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'complete', prefix: lastWord, cwd: currentCwd }));
        }
        return;
      }

      // Enter: Submit and execute command
      if (domEvent.key === 'Enter') {
        domEvent.preventDefault();
        term.write('\r\n');

        const trimmed = inputBuffer.trim();
        if (!trimmed) {
          term.write(getPrompt());
          return;
        }

        history.push(trimmed);
        historyIndex = -1;

        // Internal clear/cls command
        if (trimmed.toLowerCase() === 'cls' || trimmed.toLowerCase() === 'clear') {
          term.clear();
          term.write('\x1b[2J\x1b[H\x1b[3J');
          inputBuffer = '';
          cursorIndex = 0;
          term.write(getPrompt());
          return;
        }

        // Send to backend for execution
        isRunning = true;
        // Remember whether this command may have touched the working tree so we can
        // refresh Git/tree exactly once when it exits (event-driven, no polling).
        lastCommandMayTouchRepo = true;   // any command can touch the tree; the refresh is a single cheap status call
        runLine = '';
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'exec', command: trimmed, cwd: currentCwd }));
        } else {
          isRunning = false;
          lastCommandMayTouchRepo = false;
          inputBuffer = '';
          cursorIndex = 0;
          term.write('\x1b[38;2;219;88;96m[not connected to the backend - close and reopen this terminal]\x1b[0m\r\n' + getPrompt());
        }
        return;
      }

      // Normal printable character
      if (key.length === 1 && !ctrl && !domEvent.altKey) {
        domEvent.preventDefault();
        inputBuffer = inputBuffer.slice(0, cursorIndex) + key + inputBuffer.slice(cursorIndex);
        cursorIndex++;
        redrawLine();
      }
    });

    // Handle Pasting from clipboard
    const dataDisposable = term.onData((data) => {
      // If multi-character paste (data length > 1) and idle
      if (!isRunning && data.length > 1 && !data.includes('\x1b')) {
        const clean = data.replace(/[\r\n]+/g, ' ');
        inputBuffer = inputBuffer.slice(0, cursorIndex) + clean + inputBuffer.slice(cursorIndex);
        cursorIndex += clean.length;
        redrawLine();
      }
    });

    const clearHandler = () => {
      term.clear();
      term.write('\x1b[2J\x1b[H\x1b[3J');
      redrawLine();
    };
    registerClearHandler(id, clearHandler);

    const handleResize = () => {
      try {
        fitAddon.fit();
      } catch {}
    };
    window.addEventListener('resize', handleResize);

    const resizeObserver = new ResizeObserver(() => {
      if (!containerRef.current || !containerRef.current.isConnected || containerRef.current.offsetWidth === 0) return;
      try { fitAddon.fit(); } catch {}
    });
    resizeObserver.observe(containerRef.current);

    setTimeout(() => {
      try {
        if (containerRef.current && containerRef.current.offsetWidth > 0 && term.element?.isConnected) {
          fitAddon.fit();
        }
      } catch {}
    }, 80);

    return () => {
      unregisterClearHandler(id);
      window.removeEventListener('resize', handleResize);
      resizeObserver.disconnect();
      keyDisposable.dispose();
      dataDisposable.dispose();
      ws.onclose = null;
      ws.close();
      term.dispose();
    };
  }, [id, shell, cwd]);

  useEffect(() => {
    if (isActive && fitRef.current && termRef.current) {
      setTimeout(() => {
        try {
          fitRef.current?.fit();
          termRef.current?.focus();
        } catch {}
      }, 50);
    }
  }, [isActive]);

  return (
    <div
      ref={containerRef}
      className={`w-full h-full p-1 overflow-hidden ${isActive ? 'block' : 'hidden'}`}
    />
  );
};

const SEARCH_DECO = {
  matchBackground: '#515c6a', matchBorder: '#515c6a', matchOverviewRuler: '#d18616',
  activeMatchBackground: '#a8ac94', activeMatchBorder: '#e2b93d', activeMatchColorOverviewRuler: '#a8ac94',
};

/** VS Code style find widget: search is scoped to THIS terminal's buffer only. */
const TerminalSearchBar: React.FC<{ search: React.MutableRefObject<SearchAddon | null>; tick: number; onClose: () => void }> = ({ search, tick, onClose }) => {
  const [q, setQ] = useState('');
  const [cs, setCs] = useState(false);
  const [re, setRe] = useState(false);
  const [ww, setWw] = useState(false);
  const [miss, setMiss] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [tick]);

  const opts = (incremental = false) => ({ caseSensitive: cs, regex: re, wholeWord: ww, incremental, decorations: SEARCH_DECO });
  const find = (dir: 1 | -1, text = q, incremental = false) => {
    if (!text) { search.current?.clearDecorations(); setMiss(false); return; }
    const ok = dir === 1 ? search.current?.findNext(text, opts(incremental)) : search.current?.findPrevious(text, opts(incremental));
    setMiss(!ok);
  };
  useEffect(() => { find(1); /* eslint-disable-next-line */ }, [cs, re, ww]);

  const tgl = (on: boolean) => `px-1.5 h-5 rounded text-[11px] font-mono ${on ? 'bg-jb-blue text-white' : 'text-jb-textMuted hover:bg-jb-hover hover:text-white'}`;
  return (
    <div className="absolute top-1.5 right-4 z-20 flex items-center gap-1 bg-jb-menu border border-jb-border rounded shadow-xl px-1.5 py-1 font-sans text-[12px]">
      <input
        ref={input}
        value={q}
        placeholder="Find"
        onChange={(e) => { setQ(e.target.value); find(1, e.target.value, true); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? -1 : 1); }
          else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        }}
        className={`w-44 bg-jb-bg border rounded px-1.5 py-0.5 text-white outline-none ${miss ? 'border-jb-red' : 'border-jb-border focus:border-jb-blue'}`}
      />
      <button title="Match Case" onClick={() => setCs((v) => !v)} className={tgl(cs)}>Aa</button>
      <button title="Match Whole Word" onClick={() => setWw((v) => !v)} className={tgl(ww)}>ab</button>
      <button title="Use Regular Expression" onClick={() => setRe((v) => !v)} className={tgl(re)}>.*</button>
      <button title="Previous (Shift+Enter)" onClick={() => find(-1)} className="p-0.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"><ChevronUp className="w-3.5 h-3.5" /></button>
      <button title="Next (Enter)" onClick={() => find(1)} className="p-0.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"><ChevronDown className="w-3.5 h-3.5" /></button>
      <button title="Close (Esc)" onClick={onClose} className="p-0.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"><X className="w-3.5 h-3.5" /></button>
    </div>
  );
};

const PtyTerminalSession: React.FC<TerminalSessionProps> = ({
  id, isActive, workspacePath, shell, cwd, registerClearHandler, unregisterClearHandler, onBusy,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTick, setSearchTick] = useState(0);
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  const glCtl = useRef<{ enable(): void; disable(): void } | null>(null);
  useTerminalFont(termRef, fitRef);

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      theme: getTerminalTheme(),
      ...termFont(),
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    searchRef.current = search;
    term.open(containerRef.current);
    const linkCwd = cwd || workspacePath;
    attachLinks(term, linkCwd);
    let disposed = false;
    let gl: WebglAddon | null = null;
    // browsers cap live WebGL contexts (~16): only the visible tab owns one, hidden tabs fall back to the DOM renderer
    const enableGl = () => {
      if (gl || disposed) return;
      const el = containerRef.current;
      if (!el || !el.isConnected || el.offsetWidth === 0) return;     // WebGL can only start in a visible container
      try {
        const g = new WebglAddon();
        g.onContextLoss(() => { if (disposed) return; try { g.dispose(); } catch {} if (gl === g) gl = null; });
        term.loadAddon(g);
        gl = g;
      } catch { gl = null; /* DOM renderer */ }
    };
    const disableGl = () => { try { gl?.dispose(); } catch {} gl = null; };
    glCtl.current = { enable: enableGl, disable: disableGl };
    termRef.current = term;
    fitRef.current = fit;
    const safeFit = () => {
      if (disposed) return;
      const el = containerRef.current;
      if (!el || !el.isConnected || el.offsetWidth === 0) return;
      if (activeRef.current) enableGl();
      try { fit.fit(); } catch {}
    };
    safeFit();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ shell, cols: String(term.cols), rows: String(term.rows) });
    const startDir = cwd || workspacePath;
    if (startDir) q.set('cwd', startDir);
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/pty?${q}`);

    let typed = false;
    let quiet: any = null;
    ws.onmessage = (ev) => {
      let m: any;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'data') {
        term.write(m.data);
        if (typed) {          // after the user ran something: refresh git/tree once the output goes quiet
          clearTimeout(quiet);
          quiet = setTimeout(() => { typed = false; window.dispatchEvent(new CustomEvent('jetide:git-refresh')); }, 1500);
        }
      } else if (m.type === 'busy') onBusy?.(id, !!m.busy);
      else if (m.type === 'exit') { onBusy?.(id, false); term.write(`\r\n\x1b[2m[process exited with code ${m.code}]\x1b[0m\r\n`); }
      else if (m.type === 'error') term.write(`\r\n\x1b[31m${m.message}\x1b[0m\r\n`);
    };
    ws.onclose = () => term.write('\r\n\x1b[2m[terminal closed - open a new one with +]\x1b[0m\r\n');

    const dataSub = term.onData((d) => {
      if (d.includes('\r')) typed = true;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data: d }));
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      // Ctrl+F: search INSIDE this terminal only (never the editor / project)
      if (mod && !e.shiftKey && !e.altKey && k === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        setSearchTick((t) => t + 1);
        return false;
      }
      // Ctrl+C with a selection copies; without a selection it falls through and sends ^C (SIGINT) to the running process
      if (mod && k === 'c' && (term.hasSelection() || e.shiftKey)) {
        e.preventDefault();
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
        return false;
      }
      if (mod && e.shiftKey && k === 'v') {
        e.preventDefault();
        void navigator.clipboard.readText().then((t) => term.paste(t)).catch(() => {});
        return false;
      }
      return true;
    });

    registerClearHandler(id, () => term.clear());
    const ro = new ResizeObserver(safeFit);
    ro.observe(containerRef.current);
    const onTheme = () => { term.options.theme = getTerminalTheme(); };
    window.addEventListener('jetide:theme-changed', onTheme);

    return () => {
      disposed = true;
      unregisterClearHandler(id);
      window.removeEventListener('jetide:theme-changed', onTheme);
      ro.disconnect();
      try { dataSub.dispose(); resizeSub.dispose(); } catch {}
      ws.onclose = null;
      ws.onmessage = null;
      try { ws.close(); } catch {}
      clearTimeout(quiet);
      try { gl?.dispose(); } catch {}                // addon BEFORE the terminal
      gl = null;
      termRef.current = null;
      fitRef.current = null;
      try { term.dispose(); } catch {}
    };
  }, [id, shell, cwd]);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (isActive) { glCtl.current?.enable(); fitRef.current?.fit(); termRef.current?.focus(); }
        else glCtl.current?.disable();
      } catch {}
    }, isActive ? 50 : 0);
    return () => clearTimeout(t);
  }, [isActive]);

  return (
    <div className={`relative w-full h-full ${isActive ? 'block' : 'hidden'}`}>
      <div ref={containerRef} className="w-full h-full p-1 overflow-hidden" />
      {searchOpen && (
        <TerminalSearchBar
          search={searchRef}
          tick={searchTick}
          onClose={() => { searchRef.current?.clearDecorations(); setSearchOpen(false); termRef.current?.focus(); }}
        />
      )}
    </div>
  );
};

export const TerminalView: React.FC = () => {
  const { workspacePath, setBottomWindowOpen, setActiveBottomTab } = useIDE();

  const [shells, setShells] = useState<Array<{ id: string; label: string }>>([]);
  const shellsRef = useRef(shells);
  shellsRef.current = shells;
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [ptyOk, setPtyOk] = useState<boolean | null>(null);
  const [busyTabs, setBusyTabs] = useState<Record<string, boolean>>({});
  useEffect(() => {
    waitForBackend().then(() => fetch('/api/env/pty')).then((r) => r.json())
      .then((d) => setPtyOk(!!d.available)).catch(() => setPtyOk(false));
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => waitForBackend().then(() => fetch('/api/env/shells')).then(r => r.json()).then(d => {
      if (!alive || !d.success || !d.shells?.length) return;
      shellLabels = Object.fromEntries(d.shells.map((s: any) => [s.id, s.label]));
      setShells(d.shells);
      setTabs((prev) => (prev.length ? prev : [{ id: 'term-1', name: `${d.shells[0].label} (1)`, shell: d.shells[0].id }]));
      setActiveTabId((cur) => cur || 'term-1');
    }).catch(() => {});
    void load();
    window.addEventListener('jetide:backend-up', load);          // backend came up / restarted later
    return () => { alive = false; window.removeEventListener('jetide:backend-up', load); };
  }, []);

  const [shellMenuOpen, setShellMenuOpen] = useState<boolean>(false);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number } | null>(null);
  const nextNumberRef = useRef<number>(2);

  const dropdownBtnRef = useRef<HTMLButtonElement>(null);
  const dropdownMenuRef = useRef<HTMLDivElement>(null);
  const clearHandlersRef = useRef<Map<string, () => void>>(new Map());

  const registerClearHandler = (id: string, fn: () => void) => {
    clearHandlersRef.current.set(id, fn);
  };

  const unregisterClearHandler = (id: string) => {
    clearHandlersRef.current.delete(id);
  };

  const handleCreateTab = (shellArg?: string, cwd?: string, customName?: string) => {
    const shell = shellArg || shellsRef.current[0]?.id;
    if (!shell) return;
    const newId = `term-${Date.now()}`;
    const shellTitle = getShellTitle(shell);
    const folder = cwd ? (cwd.split(/[\\/]/).pop() || cwd) : '';
    const newName = customName || (folder ? `${shellTitle} (${folder})` : `${shellTitle} (${nextNumberRef.current++})`);
    setTabs((prev) => [...prev, { id: newId, name: newName, shell, cwd }]);
    setActiveTabId(newId);
    setShellMenuOpen(false);
  };

  const handleToggleMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (shellMenuOpen) {
      setShellMenuOpen(false);
    } else {
      if (dropdownBtnRef.current) {
        const rect = dropdownBtnRef.current.getBoundingClientRect();
        setMenuCoords({
          top: rect.bottom + 4,
          left: Math.max(8, rect.left),
        });
      }
      setShellMenuOpen(true);
    }
  };

  useEffect(() => {
    const handleOpenTerminal = (e: any) => {
      const { cwd, shell, name } = e.detail || {};
      setBottomWindowOpen(true);
      setActiveBottomTab('terminal');
      handleCreateTab(shell, cwd, name);
    };
    window.addEventListener('jetide:open-terminal', handleOpenTerminal);
    return () => window.removeEventListener('jetide:open-terminal', handleOpenTerminal);
  }, [setBottomWindowOpen, setActiveBottomTab]);

  // Close shell dropdown on outside click
  useEffect(() => {
    if (!shellMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        dropdownMenuRef.current &&
        !dropdownMenuRef.current.contains(target) &&
        dropdownBtnRef.current &&
        !dropdownBtnRef.current.contains(target)
      ) {
        setShellMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [shellMenuOpen]);

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tabs.length === 1) {
      // If closing the only tab, clear and reset it
      const handler = clearHandlersRef.current.get(id);
      if (handler) handler();
      return;
    }

    const filtered = tabs.filter((t) => t.id !== id);
    setTabs(filtered);
    if (activeTabId === id) {
      setActiveTabId(filtered[filtered.length - 1].id);
    }
  };

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');

  const handleStartRename = (tab: TerminalTab, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingTabId(tab.id);
    setEditingName(tab.name);
  };

  const handleFinishRename = (id: string) => {
    if (editingName.trim()) {
      setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, name: editingName.trim() } : t)));
    }
    setEditingTabId(null);
  };

  const handleClearCurrent = () => {
    const handler = clearHandlersRef.current.get(activeTabId);
    if (handler) handler();
  };

  return (
    <div className="relative w-full h-full flex flex-col bg-jb-bg overflow-hidden select-none font-sans">
      {/* TERMINAL TAB STRIP */}
      <div className="h-7 bg-[#26282b] border-b border-jb-border/60 flex items-center justify-between px-2 text-[11px] text-jb-textDim shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 mr-2">
          {tabs.map((tab) => {
            const isSelected = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                onDoubleClick={(e) => handleStartRename(tab, e)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded cursor-pointer transition-colors group ${
                  isSelected
                    ? 'bg-jb-bg text-white font-medium border border-jb-border/80 shadow-sm'
                    : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/60'
                }`}
              >
                {busyTabs[tab.id] ? (
                  <span title="A command is running (Ctrl+C to stop)" className="w-3 h-3 rounded-full border-2 border-jb-green/30 border-t-jb-green animate-spin shrink-0" />
                ) : (
                  <TermIcon className="w-3 h-3 text-jb-textDim" />
                )}
                {editingTabId === tab.id ? (
                  <input
                    autoFocus
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => handleFinishRename(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleFinishRename(tab.id);
                      if (e.key === 'Escape') setEditingTabId(null);
                    }}
                    className="bg-[#1e1f22] text-white border border-jb-blue px-1 text-[11px] rounded outline-none w-20"
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="truncate max-w-[150px]" title="Double click to rename">
                    {tab.name}
                  </span>
                )}
                {tabs.length > 1 && (
                  <button
                    onClick={(e) => handleCloseTab(tab.id, e)}
                    className="p-0.5 rounded hover:bg-jb-hover text-jb-textDim hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Close Terminal"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}

          {/* New Tab Button with Shell Dropdown */}
          <div className="relative flex items-center">
            <button
              onClick={() => handleCreateTab()}
              className="p-1 rounded-l hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors flex items-center"
              title="New Terminal Session (+)"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              ref={dropdownBtnRef}
              onClick={handleToggleMenu}
              className={`p-1 rounded-r hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors -ml-0.5 ${shellMenuOpen ? 'bg-jb-hover text-white' : ''}`}
              title="Select Shell Profile"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Action controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleClearCurrent}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-jb-hover hover:text-white transition-colors"
            title="Clear Current Terminal (clear / cls / Ctrl+L)"
          >
            <Trash2 className="w-3 h-3 text-jb-textMuted" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* SESSIONS CONTAINER */}
      <div className="flex-1 w-full relative overflow-hidden">
        {ptyOk !== null && tabs.map((tab) => {
          const Session = ptyOk ? PtyTerminalSession : TerminalSession;
          return (
            <Session
              key={tab.id}
              id={tab.id}
              isActive={tab.id === activeTabId}
              workspacePath={workspacePath}
              shell={tab.shell}
              cwd={tab.cwd}
              registerClearHandler={registerClearHandler}
              unregisterClearHandler={unregisterClearHandler}
              onBusy={(tid, b) => setBusyTabs((p) => (!!p[tid] === b ? p : { ...p, [tid]: b }))}
            />
          );
        })}
      </div>

      {/* FLOATING SHELL PROFILE DROPDOWN MENU */}
      {shellMenuOpen && menuCoords && (
        <div
          ref={dropdownMenuRef}
          style={{
            position: 'fixed',
            top: `${menuCoords.top}px`,
            left: `${menuCoords.left}px`,
            zIndex: 99999,
          }}
          className="bg-[#2b2d30] border border-[#43454b] rounded shadow-2xl py-1 min-w-[210px] text-[12px] font-sans text-jb-text select-none animate-in fade-in-50 duration-100"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1 text-[10px] uppercase font-bold text-jb-textMuted tracking-wider border-b border-jb-border/60">
            Select Terminal Profile
          </div>
          {shells.map((s) => (
            <button
              key={s.id}
              onClick={() => handleCreateTab(s.id)}
              className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2.5 transition-colors"
            >
              <span className="font-mono text-[11px] font-bold w-5 text-center text-jb-textMuted">{s.id.slice(0, 2)}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
