import * as fs from 'fs';
import * as path from 'path';
import { resolveOnPathSync } from '../lspBootstrap/lspBootstrap';

export interface TerminalProfile {
  id: string; label: string; path: string; args: string[]; env: Record<string, string>; commandFlag: string[];
}
let profiles: TerminalProfile[] = [];

const splitArgs = (s: string): string[] =>
  (s.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((a) => a.replace(/^(["'])(.*)\1$/, '$2'));

function parseEnv(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const pairs: Array<[string, unknown]> = typeof v === 'string'
    ? v.split(/\r?\n/).map((l) => { const i = l.indexOf('='); return (i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1)] : ['', '']) as [string, unknown]; })
    : v && typeof v === 'object' ? Object.entries(v as Record<string, unknown>) : [];
  for (const [k, val] of pairs.slice(0, 50)) {
    if (/^[A-Za-z_]\w*$/.test(k) && typeof val === 'string' && val.length <= 2000) out[k] = val;
  }
  return out;
}

/** User-level setting only (a project file can never define which executable a terminal starts). */
export function setUserTerminalProfiles(raw: unknown): void {
  const out: TerminalProfile[] = [];
  for (const r of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const id = String(o.id ?? '').trim().toLowerCase();
    const p = String(o.path ?? '').trim();
    if (!/^[\w.-]{1,40}$/.test(id) || !p) continue;
    let file: string | null = null;
    try { file = path.isAbsolute(p) ? p : resolveOnPathSync(p); } catch {}
    if (!file) continue;
    try { if (!fs.statSync(file).isFile()) continue; } catch { continue; }
    const args = (Array.isArray(o.args) ? o.args.map(String) : splitArgs(String(o.args ?? ''))).filter((a) => a.length <= 500).slice(0, 32);
    const base = path.basename(file).toLowerCase().replace(/\.exe$/, '');
    const commandFlag = base === 'powershell' || base === 'pwsh' ? ['-NoProfile', '-Command']
      : base === 'cmd' ? ['/d', '/s', '/c'] : ['-c'];
    out.push({ id: `custom:${id}`, label: String(o.label || id).trim().slice(0, 60), path: file, args, env: parseEnv(o.env), commandFlag });
  }
  profiles = out;
}
export const listTerminalProfiles = (): TerminalProfile[] => profiles;
export const getTerminalProfile = (id: string): TerminalProfile | undefined => profiles.find((p) => p.id === id);
