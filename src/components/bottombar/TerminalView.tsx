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
