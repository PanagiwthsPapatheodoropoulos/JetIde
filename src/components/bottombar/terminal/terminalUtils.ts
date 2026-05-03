import React, { useEffect } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { findLinks, openLocation, openUrl } from '../../../utils/linkify';
import { readStoredSettings } from '../../../utils/editorSettings';

export type TerminalShellType = string;

let shellLabels: Record<string, string> = {};

export function setShellLabels(next: Record<string, string>): void {
  shellLabels = next;
}

export function getShellTitle(shell: string): string {
  return shellLabels[shell] || shell;
}

export interface TerminalTab {
  id: string;
  name: string;
  shell: TerminalShellType;
  cwd?: string;
}

export interface TerminalSessionProps {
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

export function findWordLeft(text: string, index: number): number {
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

export function findWordRight(text: string, index: number): number {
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

export function termFont(): { fontFamily: string; fontSize: number } {
  const s = readStoredSettings();
  const size = parseFloat(s.terminalFontSize) || parseFloat(s.fontSize) || 12.5;
  const family =
    (typeof s.terminalFontFamily === 'string' && s.terminalFontFamily.trim()) ||
    (typeof s.fontFamily === 'string' && s.fontFamily.trim()) || DEFAULT_TERM_FONT;
  return { fontFamily: family, fontSize: Math.min(40, Math.max(8, size)) };
}

/** Applies Settings changes to a live terminal (the font must be loaded before xterm re-measures, or the cursor drifts). */
export function useTerminalFont(
  termRef: React.MutableRefObject<Terminal | null>,
  fitRef: React.MutableRefObject<FitAddon | null>
) {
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

export function attachLinks(term: Terminal, cwd: string): void {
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
