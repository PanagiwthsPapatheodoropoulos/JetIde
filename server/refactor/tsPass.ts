import * as fs from 'fs';
import * as path from 'path';
import { type MovePlan, k, isInside, posix, isFile, readSmall } from './helpers';

// ===================================================================== TS / JS Path Aliases (tsconfig/jsconfig)
interface TsPathAlias {
  prefix: string;        // e.g. "@/" or "~/"
  targetDir: string;     // e.g. "C:/.../src/"
}

function loadTsConfigAliases(ws: string): TsPathAlias[] {
  const aliases: TsPathAlias[] = [];
  for (const cfgName of ['tsconfig.json', 'jsconfig.json']) {
    const cfgPath = path.join(ws, cfgName);
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
      const json = JSON.parse(raw);
      const baseUrl = json.compilerOptions?.baseUrl ? path.resolve(ws, json.compilerOptions.baseUrl) : ws;
      const paths = json.compilerOptions?.paths || {};
      for (const [pattern, targets] of Object.entries(paths)) {
        if (!Array.isArray(targets) || !targets.length) continue;
        const targetStr = (targets as string[])[0];
        if (pattern.endsWith('/*') && targetStr.endsWith('/*')) {
          aliases.push({
            prefix: pattern.slice(0, -1),
            targetDir: path.resolve(baseUrl, targetStr.slice(0, -1)),
          });
        } else if (pattern === targetStr) {
          aliases.push({
            prefix: pattern,
            targetDir: path.resolve(baseUrl, targetStr),
          });
        }
      }
    } catch {}
  }
  return aliases;
}

// ===================================================================== TS / JS
const TS_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const SPEC_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\b(?:jest|vi)\.mock\s*\(\s*)(['"])((?:@\/|~\/|\.{1,2}(?:\/|$))[^'"\n]*)\2/g;

interface Resolved {
  file: string;
  form: 'exact' | 'bare' | 'index' | 'jsToTs' | 'alias';
  alias?: TsPathAlias;
}

function resolveSpec(from: string, spec: string, aliases: TsPathAlias[]): Resolved | null {
  // Check tsconfig/jsconfig path aliases first (e.g. "@/components/Button")
  for (const al of aliases) {
    if (spec === al.prefix.replace(/\/$/, '') || spec.startsWith(al.prefix)) {
      const sub = spec.slice(al.prefix.length);
      const base = path.resolve(al.targetDir, sub);
      if (isFile(base)) return { file: base, form: 'alias', alias: al };
      for (const e of TS_EXT) if (isFile(base + e)) return { file: base + e, form: 'alias', alias: al };
      for (const e of TS_EXT) if (isFile(path.join(base, 'index' + e))) return { file: path.join(base, 'index' + e), form: 'alias', alias: al };
      const m = /\.[cm]?jsx?$/.exec(base);
      if (m) {
        const stem = base.slice(0, -m[0].length);
        for (const e of ['.ts', '.tsx', '.mts', '.cts']) if (isFile(stem + e)) return { file: stem + e, form: 'alias', alias: al };
      }
      return { file: base, form: 'alias', alias: al };
    }
  }

  // Relative imports
  const base = path.resolve(path.dirname(from), spec);
  if (isFile(base)) return { file: base, form: 'exact' };
  for (const e of TS_EXT) if (isFile(base + e)) return { file: base + e, form: 'bare' };
  for (const e of TS_EXT) if (isFile(path.join(base, 'index' + e))) return { file: path.join(base, 'index' + e), form: 'index' };
  const m = /\.[cm]?jsx?$/.exec(base);
  if (m) {
    const stem = base.slice(0, -m[0].length);
    for (const e of ['.ts', '.tsx', '.mts', '.cts']) if (isFile(stem + e)) return { file: stem + e, form: 'jsToTs' };
  }
  return null;
}

function buildSpec(newFrom: string, newTarget: string, r: Resolved, orig: string): string {
  // If originally an alias and newTarget is still inside the alias target directory:
  if (r.form === 'alias' && r.alias && isInside(r.alias.targetDir, newTarget)) {
    let t = newTarget;
    t = t.replace(/\.[^./\\]+$/, '');
    if (t.endsWith('/index')) t = t.slice(0, -6);
    let sub = posix(path.relative(r.alias.targetDir, t));
    if (sub.startsWith('/')) sub = sub.slice(1);
    return r.alias.prefix + sub;
  }

  let t = newTarget;
  if (r.form === 'bare' || r.form === 'alias') t = t.replace(/\.[^./\\]+$/, '');
  else if (r.form === 'index') t = path.dirname(t);
  else if (r.form === 'jsToTs') t = t.replace(/\.[^./\\]+$/, '') + (/\.[cm]?jsx?$/.exec(orig)?.[0] ?? '.js');
  let rel = posix(path.relative(path.dirname(newFrom), t));
  if (rel === '') rel = '.';
  if (rel !== '.' && rel !== '..' && !rel.startsWith('./') && !rel.startsWith('../')) rel = './' + rel;
  return rel;
}

export async function tsPass(ws: string, files: string[], map: (p: string) => string, plan: MovePlan) {
  const aliases = loadTsConfigAliases(ws);
  for (const f of files) {
    if (!TS_EXT.includes(path.extname(f).toLowerCase())) continue;
    const tf = await readSmall(f);
    if (!tf || !/(from|import|require|mock)/.test(tf.text)) continue;
    const newF = map(f);
    const moved = k(newF) !== k(f);
    const out = tf.text.replace(SPEC_RE, (m, pre: string, q: string, spec: string) => {
      const res: Resolved | null = resolveSpec(f, spec, aliases)
        ?? (moved ? { file: path.resolve(path.dirname(f), spec), form: 'exact' } : null);
      if (!res) return m;
      const newTarget = map(res.file);
      if (!moved && k(newTarget) === k(res.file)) return m;
      // both moved together (folder move): the relative path is unchanged (unless alias)
      if (res.form !== 'alias' && path.relative(path.dirname(newF), newTarget) === path.relative(path.dirname(f), res.file)) return m;
      const ns = buildSpec(newF, newTarget, res, spec);
      return ns === spec ? m : `${pre}${q}${ns}${q}`;
    });
    if (out !== tf.text) plan.set(f, { text: out, encoding: tf.encoding, bom: tf.bom });
  }
}
