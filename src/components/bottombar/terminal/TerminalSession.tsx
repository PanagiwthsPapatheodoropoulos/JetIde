import React, { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { getTerminalTheme } from '../../../theme/themeManager';
import {
  attachLinks,
  findWordLeft,
  findWordRight,
  getShellTitle,
  TerminalSessionProps,
  termFont,
  useTerminalFont,
} from './terminalUtils';

export const TerminalSession: React.FC<TerminalSessionProps> = ({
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
