import { useSyncExternalStore } from 'react';

export interface KeyAction { id: string; label: string; group: string; combo: string }

export const IS_ELECTRON = typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || !!((window as any).electronAPI || (window as any).electron));
const BROWSER_ALT: Record<string, string> = { pull: 'Ctrl+Alt+U', goToFile: 'Ctrl+Alt+G' };

export const DEFAULT_ACTIONS: KeyAction[] = [
  { id: 'searchEverywhere', label: 'Search Everywhere / Quick Open', group: 'Navigation', combo: 'Ctrl+P' },
  { id: 'recentFiles', label: 'Recent Files', group: 'Navigation', combo: 'Ctrl+E' },
  { id: 'symbolSearch', label: 'Go to Symbol', group: 'Navigation', combo: 'Ctrl+Alt+Shift+N' },
  { id: 'actionSearch', label: 'Find Action', group: 'Navigation', combo: 'Ctrl+Shift+A' },
  { id: 'goToFile', label: 'Go to File', group: 'Navigation', combo: 'Ctrl+Shift+N' },
  { id: 'gotoLine', label: 'Go to Line', group: 'Navigation', combo: 'Ctrl+G' },
  { id: 'viewLogs', label: 'Open Backend Log', group: 'Navigation', combo: 'Ctrl+Alt+Shift+L' },
  { id: 'findInFiles', label: 'Find in Files', group: 'Navigation', combo: 'Ctrl+Shift+F' },
  { id: 'replaceInFiles', label: 'Replace in Files', group: 'Navigation', combo: 'Ctrl+Shift+R' },
  { id: 'openFile', label: 'Open File', group: 'Navigation', combo: 'Ctrl+O' },
  { id: 'openFolder', label: 'Open Folder', group: 'Navigation', combo: 'Ctrl+Shift+O' },
  { id: 'newProject', label: 'New Project (All Languages & Frameworks)…', group: 'File', combo: 'Ctrl+Alt+N' },
  { id: 'newCppProject', label: 'New C++ Project (CMake)…', group: 'File', combo: '' },
  { id: 'newRustProject', label: 'New Rust Project (Cargo)…', group: 'File', combo: '' },
  { id: 'newGoProject', label: 'New Go Project…', group: 'File', combo: '' },
  { id: 'newPythonProject', label: 'New Python Project…', group: 'File', combo: '' },
  { id: 'newReactProject', label: 'New React / Vite Project…', group: 'File', combo: '' },
  { id: 'newJavaProject', label: 'New Java Project (Maven)…', group: 'File', combo: '' },
  { id: 'newDotnetProject', label: 'New C# .NET Project…', group: 'File', combo: '' },
  { id: 'newScratch', label: 'New Scratch File…', group: 'File', combo: 'Ctrl+Alt+Shift+Insert' },
  { id: 'saveAll', label: 'Save All', group: 'File', combo: 'Ctrl+Shift+S' },
  { id: 'closeTab', label: 'Close Active Tab', group: 'Navigation', combo: 'Ctrl+F4' },
  { id: 'reopenTab', label: 'Reopen Closed Tab', group: 'Navigation', combo: 'Ctrl+Shift+T' },
  { id: 'navBack', label: 'Back', group: 'Navigation', combo: 'Ctrl+Alt+Left' },
  { id: 'navForward', label: 'Forward', group: 'Navigation', combo: 'Ctrl+Alt+Right' },
  { id: 'settings', label: 'Settings', group: 'Navigation', combo: 'Ctrl+Alt+S' },
  { id: 'reloadWindow', label: 'Reload Window (Refresh)', group: 'Window', combo: 'Ctrl+Alt+R' },
  { id: 'refreshWorkspace', label: 'Refresh Workspace & Git', group: 'Project', combo: 'Ctrl+Shift+F5' },
  { id: 'run', label: 'Run', group: 'Run', combo: 'Shift+F10' },
  { id: 'editConfigurations', label: 'Edit Configurations…', group: 'Run', combo: 'Alt+Shift+F10' },
  { id: 'toolProject', label: 'Project', group: 'Tool windows', combo: 'Alt+1' },
  { id: 'toolBookmarks', label: 'Bookmarks', group: 'Tool windows', combo: 'Alt+2' },
  { id: 'toggleDatabase', label: 'Database Console', group: 'Tool windows', combo: 'Alt+3' },
  { id: 'toggleRun', label: 'Run Console', group: 'Tool windows', combo: 'Alt+4' },
  { id: 'toggleTests', label: 'Test Runner', group: 'Tool windows', combo: 'Alt+5' },
  { id: 'toggleProblems', label: 'Problems', group: 'Tool windows', combo: 'Alt+6' },
  { id: 'toolStructure', label: 'Structure', group: 'Tool windows', combo: 'Alt+7' },
  { id: 'toolBuild', label: 'Build Tools (Maven / Cargo / Go)', group: 'Tool windows', combo: 'Alt+8' },
  { id: 'toolExtensions', label: 'Extensions', group: 'Tool windows', combo: 'Ctrl+Shift+X' },
  { id: 'toolTodo', label: 'TODO', group: 'Tool windows', combo: 'Alt+Shift+T' },
  { id: 'toggleGit', label: 'Git Log', group: 'Tool windows', combo: 'Alt+9' },
  { id: 'toolCommit', label: 'Commit', group: 'Tool windows', combo: 'Alt+0' },
  { id: 'toggleTerminal', label: 'Terminal', group: 'Tool windows', combo: 'Alt+F12' },
  { id: 'commit', label: 'Commit…', group: 'Version control', combo: 'Ctrl+K' },
  { id: 'rollback', label: 'Rollback…', group: 'Version control', combo: 'Ctrl+Alt+Z' },
  { id: 'push', label: 'Push…', group: 'Version control', combo: 'Ctrl+Shift+K' },
  { id: 'pull', label: 'Update Project (Pull)', group: 'Version control', combo: 'Ctrl+T' },
  { id: 'branches', label: 'Branches', group: 'Version control', combo: 'Ctrl+Shift+`' },
  { id: 'gitMenu', label: 'VCS Operations Menu', group: 'Version control', combo: 'Alt+`' },
];

const KEY = 'jetide_keymap';
const load = (): Record<string, string> => { try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
let overrides: Record<string, string> = load();
let keymapVersion = 0;
const listeners = new Set<() => void>();

function subscribeKeymap(cb: () => void) {
  listeners.add(cb);
  const handle = () => cb();
  window.addEventListener('jetide:keymap-changed', handle);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('jetide:keymap-changed', handle);
  };
}

export function useKeymapVersion(): number {
  return useSyncExternalStore(subscribeKeymap, () => keymapVersion);
}

const persist = () => {
  try { localStorage.setItem(KEY, JSON.stringify(overrides)); } catch {}
  keymapVersion++;
  window.dispatchEvent(new Event('jetide:keymap-changed'));   // subscribeKeymap already listens to this event
};
const defaultOf = (id: string): string => {
  if (!IS_ELECTRON && BROWSER_ALT[id]) return BROWSER_ALT[id];
  return DEFAULT_ACTIONS.find((a) => a.id === id)?.combo ?? '';
};
export const defaultCombo = defaultOf;

export const VSCODE_PRESET_COMBOS: Record<string, string> = {
  actionSearch: 'Ctrl+Shift+P',
  searchEverywhere: 'Ctrl+P',
  goToFile: 'Ctrl+P',
  replaceInFiles: 'Ctrl+Shift+H',
  symbolSearch: 'Ctrl+T',
  pull: 'Ctrl+Alt+U',
  settings: 'Ctrl+,',
  closeTab: 'Ctrl+W',
  toggleTerminal: 'Ctrl+`',
  run: 'F5',
  toolProject: 'Ctrl+Shift+E',
  toggleGit: 'Ctrl+Shift+G',
  toggleProblems: 'Ctrl+Shift+M',
};

export function applyKeymapPreset(preset: 'jetbrains' | 'vscode'): void {
  overrides = {};
  if (preset === 'vscode') {
    for (const [id, combo] of Object.entries(VSCODE_PRESET_COMBOS)) {
      overrides[id] = combo;
    }
  }
  persist();
}

export function detectActivePreset(): 'jetbrains' | 'vscode' | 'custom' {
  const keys = Object.keys(overrides);
  if (keys.length === 0) return 'jetbrains';
  const vsKeys = Object.keys(VSCODE_PRESET_COMBOS);
  const isVscode = vsKeys.length === keys.length && vsKeys.every((k) => overrides[k] === VSCODE_PRESET_COMBOS[k]);
  if (isVscode) return 'vscode';
  return 'custom';
}

export const effectiveCombo = (id: string): string => (id in overrides ? overrides[id] : defaultOf(id));

export function tip(label: string, id: string): string {
  const combo = effectiveCombo(id);
  return combo ? `${label} (${combo})` : label;
}

export function findConflicts(): Array<{ combo: string; actions: string[] }> {
  const map = new Map<string, string[]>();
  for (const a of DEFAULT_ACTIONS) {
    const c = effectiveCombo(a.id);
    if (!c) continue;
    const list = map.get(c) ?? [];
    list.push(a.id);
    map.set(c, list);
  }
  return [...map.entries()]
    .filter(([_, list]) => list.length > 1)
    .map(([combo, actions]) => ({ combo, actions }));
}
export function setCombo(id: string, combo: string): void {
  overrides = { ...overrides };
  if (combo === defaultOf(id)) delete overrides[id]; else overrides[id] = combo;   // '' = unbound
  persist();
}
export function resetKeymap(): void { overrides = {}; persist(); }
export const exportKeymap = (): Record<string, string> => ({ ...overrides });
export function importKeymap(map: Record<string, unknown>): void {
  overrides = {};
  for (const [id, v] of Object.entries(map || {})) if (typeof v === 'string' && DEFAULT_ACTIONS.some((a) => a.id === id)) overrides[id] = v;
  persist();
}

interface Parsed { ctrl: boolean; alt: boolean; shift: boolean; code: string }
const NAMED: Record<string, string> = { '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '\\': 'Backslash', Enter: 'Enter', Esc: 'Escape', Escape: 'Escape', Space: 'Space', Tab: 'Tab', Delete: 'Delete', Backspace: 'Backspace', Insert: 'Insert', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' };
const REV: Record<string, string> = Object.fromEntries(Object.entries(NAMED).filter(([k]) => k !== 'Esc').map(([k, v]) => [v, k]));
const cache = new Map<string, Parsed | null>();
function parse(combo: string): Parsed | null {
  if (!combo) return null;
  if (cache.has(combo)) return cache.get(combo)!;
  const parts = combo.split('+');
  const key = parts.pop() || '';
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  let code = NAMED[key] ?? key;
  if (/^[A-Za-z]$/.test(key)) code = `Key${key.toUpperCase()}`;
  else if (/^\d$/.test(key)) code = `Digit${key}`;
  else if (/^F\d{1,2}$/i.test(key)) code = key.toUpperCase();
  const p: Parsed | null = key ? { ctrl: mods.has('ctrl') || mods.has('cmd'), alt: mods.has('alt'), shift: mods.has('shift'), code } : null;
  cache.set(combo, p);
  return p;
}
export function matches(e: KeyboardEvent, combo: string): boolean {
  if (e.getModifierState?.('AltGraph')) return false;   // AltGr types characters on non-US layouts
  const p = parse(combo);
  return !!p && (e.ctrlKey || e.metaKey) === p.ctrl && e.altKey === p.alt && e.shiftKey === p.shift && e.code === p.code;
}
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  let key = '';
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
  else key = REV[e.code] ?? '';
  if (!key) return null;
  return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
}

/** Runs the action bound to this key event. Also swallows an action's ORIGINAL default when the user moved it, so removed bindings stay dead. */
export function handleKeymapEvent(e: KeyboardEvent, run: Record<string, () => void>): boolean {
  const t = e.target as HTMLElement | null;
  if (t && ['INPUT', 'TEXTAREA'].includes(t.tagName) && !e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d/.test(e.code)) return false;
  for (const a of DEFAULT_ACTIONS) {
    const c = effectiveCombo(a.id);
    const fn = run[a.id];
    if (c && fn && matches(e, c)) { e.preventDefault(); fn(); return true; }
  }
  for (const a of DEFAULT_ACTIONS) {
    const d = defaultOf(a.id);                       // platform default (browser alternatives included), not the Electron one
    if (d && effectiveCombo(a.id) !== d && matches(e, d) && !DEFAULT_ACTIONS.some((b) => { const c = effectiveCombo(b.id); return !!c && matches(e, c); })) {
      e.preventDefault();
      return true;
    }
  }
  return false;
}