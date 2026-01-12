import * as fs from 'fs';
import * as path from 'path';
import { stripJsonc } from '../extensions/themeManager';
import { FORMATTERS } from './formatters';
import { atomicWrite } from '../fs/fileIO';

/** Only harmless keys: NEVER executable paths (a cloned repo must not be able to choose which binary JetIDE runs). */
const TYPES: Record<string, 'string' | 'number' | 'boolean'> = {
  fontSize: 'number', tabSize: 'number', fontFamily: 'string', lineNumbers: 'string', wordWrap: 'string', minimap: 'boolean',
  renderWhitespace: 'string', bracketPairColorization: 'boolean', stickyScroll: 'boolean',
  formatOnSave: 'boolean', trimTrailingWhitespace: 'boolean', insertFinalNewline: 'boolean',
  autoSave: 'string', autoSaveDelay: 'number', excludedFolders: 'string',
};
const VSCODE_MAP: Record<string, string> = {
  'editor.tabSize': 'tabSize', 'editor.fontSize': 'fontSize', 'editor.wordWrap': 'wordWrap', 'editor.formatOnSave': 'formatOnSave',
  'files.trimTrailingWhitespace': 'trimTrailingWhitespace', 'files.insertFinalNewline': 'insertFinalNewline',
};
export const projectSettingsFile = (ws: string) => path.join(ws, '.jetide', 'settings.json');

type Val = string | number | boolean;
function sanitize(raw: unknown): Record<string, Val> {
  const out: Record<string, Val> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const fm = /^formatter\.([a-z]+)$/.exec(k);
    if (fm) {
      if (typeof v === 'string' && (v === 'auto' || FORMATTERS[v]?.langs.includes(fm[1]))) out[k] = v;
      continue;
    }
    const t = TYPES[k];
    if (!t || typeof v !== t) continue;
    if (t === 'string' && (v as string).length > 500) continue;
    if (t === 'number' && !Number.isFinite(v as number)) continue;
    out[k] = v as Val;
  }
  return out;
}
const readJson = (file: string): unknown => {
  try {
    if (fs.statSync(file).size > 256 * 1024) return {};
    return JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8')));
  } catch { return {}; }
};

/** .vscode/settings.json (mapped keys only) overlaid by .jetide/settings.json. */
export function readProjectSettings(ws: string): Record<string, Val> {
  const vs = readJson(path.join(ws, '.vscode', 'settings.json')) as Record<string, unknown>;
  const mapped: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(VSCODE_MAP)) if (vs && from in vs) mapped[to] = vs[from];
  return { ...sanitize(mapped), ...sanitize(readJson(projectSettingsFile(ws))) };
}

/** Merges `patch` into .jetide/settings.json. A null value removes the key. */
export async function writeProjectSettings(ws: string, patch: unknown): Promise<Record<string, Val>> {
  const current = sanitize(readJson(projectSettingsFile(ws)));
  const p = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
  const add = sanitize(p);
  for (const k of Object.keys(p)) if (p[k] === null) delete current[k];
  const next = { ...current, ...add };
  fs.mkdirSync(path.dirname(projectSettingsFile(ws)), { recursive: true });
  await atomicWrite(projectSettingsFile(ws), Buffer.from(JSON.stringify(next, null, 2) + '\n'));
  return next;
}
