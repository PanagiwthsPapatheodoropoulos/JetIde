import * as fs from 'fs';
import * as path from 'path';
import { type MovePlan, isInside, posix, isFile, readSmall } from './helpers';

// ===================================================================== Python
const pyRoot = (ws: string, p: string) => {
  const s = path.join(ws, 'src');
  return fs.existsSync(s) && isInside(s, p) ? s : ws;
};

function pyModuleOf(ws: string, p: string): string | null {
  const root = pyRoot(ws, p);
  if (!isInside(root, p)) return null;
  const rel = posix(path.relative(root, p)).replace(/\.py$/, '').replace(/\/__init__$/, '');
  if (!rel || rel.startsWith('..')) return null;
  const parts = rel.split('/');
  return parts.every((s) => /^[A-Za-z_]\w*$/.test(s)) ? parts.join('.') : null;
}

export async function pyPass(ws: string, files: string[], src: string, dest: string, map: (p: string) => string, plan: MovePlan) {
  const oldMod = pyModuleOf(ws, src), newMod = pyModuleOf(ws, dest);
  const rewriteMod = (m: string) =>
    oldMod && newMod && oldMod !== newMod
      ? (m === oldMod ? newMod : m.startsWith(oldMod + '.') ? newMod + m.slice(oldMod.length) : m)
      : m;

  // Split old module into package and module name for `from pkg import mod` rewriting
  const oldPkg = oldMod && oldMod.includes('.') ? oldMod.slice(0, oldMod.lastIndexOf('.')) : '';
  const oldBaseName = oldMod ? (oldMod.includes('.') ? oldMod.slice(oldMod.lastIndexOf('.') + 1) : oldMod) : '';
  const newPkg = newMod && newMod.includes('.') ? newMod.slice(0, newMod.lastIndexOf('.')) : '';

  for (const f of files) {
    if (path.extname(f).toLowerCase() !== '.py') continue;
    const tf = await readSmall(f);
    if (!tf) continue;
    const newF = map(f);
    let text = tf.text;

    // 1. absolute: from a.b import x
    text = text.replace(/^([ \t]*from[ \t]+)([A-Za-z_][\w.]*)([ \t]+import[ \t]+)([^#\r\n]+)([ \t]*(?:#.*)?)$/gm,
      (m, a: string, mod: string, impKw: string, names: string, c: string) => {
        // Handle `from oldPkg import movedMod`
        if (oldPkg && newPkg && mod === oldPkg && oldBaseName) {
          const list = names.split(',').map((s) => s.trim());
          const matchIdx = list.findIndex((x) => x === oldBaseName || x.startsWith(`${oldBaseName} as `));
          if (matchIdx !== -1) {
            const matchedItem = list[matchIdx];
            if (list.length === 1) {
              return `${a}${newPkg}${impKw}${matchedItem}${c}`;
            }
            list.splice(matchIdx, 1);
            return `${a}${mod}${impKw}${list.join(', ')}\n${a}${newPkg}${impKw}${matchedItem}${c}`;
          }
        }
        return a + rewriteMod(mod) + impKw + names + c;
      });

    // 2. absolute: import a.b [as x], c
    text = text.replace(/^([ \t]*import[ \t]+)([\w., \t]+?)([ \t]*(?:#.*)?)$/gm, (m, a: string, list: string, c: string) => {
      let changed = false;
      const parts = list.split(',').map((p) => {
        const mm = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(p);
        if (!mm) return p.trim();
        const nn = rewriteMod(mm[1]);
        if (nn === mm[1]) return p.trim();
        changed = true;
        return mm[2] ? `${nn} as ${mm[2]}` : mm[1].includes('.') ? nn : `${nn} as ${mm[1]}`;
      });
      return changed ? a + parts.join(', ') + c : m;
    });

    // 3. relative: from .x import y (recomputed for every file: covers the moved file itself and its neighbours)
    text = text.replace(/^([ \t]*from[ \t]+)(\.+)([\w.]*)([ \t]+import\b)/gm,
      (m, a: string, dots: string, rest: string, c: string) => {
        let base = path.dirname(f);
        for (let i = 1; i < dots.length; i++) base = path.dirname(base);
        const target = path.join(base, ...rest.split('.').filter(Boolean));
        const tp = isFile(target + '.py') ? target + '.py' : target;
        const newTp = map(tp);
        const newTarget = tp.endsWith('.py') ? newTp.slice(0, -3) : newTp;
        if (path.relative(path.dirname(newF), newTarget) === path.relative(path.dirname(f), target)) return m;
        const segs = posix(path.relative(path.dirname(newF), newTarget)).split('/').filter(Boolean);
        let ups = 0;
        while (segs[ups] === '..') ups++;
        return a + '.'.repeat(ups + 1) + segs.slice(ups).join('.') + c;
      });

    if (text !== tf.text) plan.set(f, { text, encoding: tf.encoding, bom: tf.bom });
  }
}
