import * as path from 'path';
import { type MoveOptions, type MovePlan, k, isInside, esc, posix, readSmall } from './helpers';

// ===================================================================== Java
/** null = the path is not under a recognised source root */
function javaPkgFromPath(file: string): string | null {
  const n = posix(path.resolve(file));
  for (const marker of ['/src/main/java/', '/src/test/java/', '/src/java/', '/src/']) {
    const i = n.indexOf(marker);
    if (i !== -1) {
      const parts = n.slice(i + marker.length).split('/').filter(Boolean);
      parts.pop();
      return parts.join('.');
    }
  }
  return null;
}

const maskJava = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, ' '))
   .replace(/^[ \t]*(import|package)\b[^\n]*$/gm, '');
const usesName = (text: string, name: string) => new RegExp(`(?<![\\w.$])${esc(name)}(?![\\w$])`).test(maskJava(text));
const hasWildcard = (text: string, pkg: string) => new RegExp(`^[ \\t]*import\\s+${esc(pkg)}\\.\\*\\s*;`, 'm').test(text);
const hasImport = (text: string, fqn: string) => new RegExp(`^[ \\t]*import\\s+${esc(fqn)}\\s*;`, 'm').test(text);

function setPackage(text: string, pkg: string): string {
  const re = /^([ \t]*)package[ \t]+[\w.]+[ \t]*;/m;
  if (re.test(text)) {
    return pkg ? text.replace(re, (_m, ind: string) => `${ind}package ${pkg};`)
               : text.replace(/^[ \t]*package[ \t]+[\w.]+[ \t]*;[ \t]*\r?\n(\r?\n)?/m, '');
  }
  return pkg ? `package ${pkg};\n\n${text}` : text;
}

function addImport(text: string, stmt: string): string {
  if (text.includes(stmt)) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const imps = [...text.matchAll(/^[ \t]*import[ \t]+[^;\n]+;[ \t]*(?=\r?$)/gm)];
  if (imps.length) {
    const last = imps[imps.length - 1];
    const end = last.index! + last[0].length;
    return text.slice(0, end) + eol + stmt + text.slice(end);
  }
  const p = /^[ \t]*package[^;\n]*;[ \t]*(?=\r?$)/m.exec(text);
  if (p) { const end = p.index + p[0].length; return text.slice(0, end) + eol + eol + stmt + text.slice(end); }
  return stmt + eol + eol + text;
}

/** Ensure class visibility across packages: if package-private, promote to public */
function ensurePublicClass(text: string): string {
  if (!/\bpublic\s+(?:final\s+|abstract\s+|sealed\s+)*(?:class|interface|enum|record)\b/.test(text)) {
    return text.replace(/^([ \t]*)(?:(final|abstract|sealed)\s+)?(class|interface|enum|record)\b/m,
      (_m, ind: string, mod: string, kw: string) => `${ind}public ${mod ? mod + ' ' : ''}${kw}`);
  }
  return text;
}

export async function javaPass(files: string[], src: string, map: (p: string) => string, opt: MoveOptions, plan: MovePlan) {
  if (!opt.packages && !opt.imports) return;
  const java = new Map<string, { text: string; encoding: string; bom: boolean; pkg: string }>();
  for (const f of files) {
    if (path.extname(f).toLowerCase() !== '.java') continue;
    const tf = await readSmall(f);
    if (!tf) continue;
    java.set(f, { ...tf, pkg: /^\s*package\s+([\w.]+)\s*;/m.exec(tf.text)?.[1] ?? '' });
  }

  interface Move { cls: string; oldPkg: string; newPkg: string; file: string }
  const moves: Move[] = [];
  for (const [f, info] of java) {
    if (!isInside(src, f)) continue;
    const newPkg = javaPkgFromPath(map(f));
    if (newPkg === null || newPkg === info.pkg) continue;
    moves.push({ cls: path.basename(f, '.java'), oldPkg: info.pkg, newPkg, file: f });
  }
  if (!moves.length) return;
  const movedFiles = new Set(moves.map((m) => k(m.file)));

  // classes that stay behind, per package
  const stay = new Map<string, Set<string>>();
  for (const [f, info] of java) {
    if (movedFiles.has(k(f))) continue;
    (stay.get(info.pkg) ?? stay.set(info.pkg, new Set()).get(info.pkg)!).add(path.basename(f, '.java'));
  }

  for (const [f, info] of java) {
    const here = moves.find((m) => k(m.file) === k(f));
    const newPkgOfFile = here ? here.newPkg : info.pkg;
    let text = info.text;

    // Update package declaration if opt.packages is enabled
    if (here && opt.packages) {
      text = setPackage(text, here.newPkg);
      // Package-private class check: promote to public so it remains accessible across package boundary
      text = ensurePublicClass(text);
    }

    if (opt.imports) {
      for (const m of moves) {
        if (m.oldPkg) {
          const fqn = `${m.oldPkg}.${m.cls}`;
          if (m.newPkg) {
            text = text.replace(new RegExp(`(?<![\\w.])${esc(fqn)}(?![\\w$])`, 'g'), `${m.newPkg}.${m.cls}`);
          } else {
            text = text.replace(new RegExp(`^[ \\t]*import\\s+(?:static\\s+)?${esc(fqn)}[\\w.*]*\\s*;[ \\t]*\\r?\\n?`, 'gm'), '');
          }
        }
        if (here === m || !m.newPkg) continue;
        const newFqn = `${m.newPkg}.${m.cls}`;
        if (newPkgOfFile === m.newPkg) {
          text = text.replace(new RegExp(`^[ \\t]*import\\s+${esc(newFqn)}\\s*;[ \\t]*\\r?\\n`, 'm'), '');   // same package now: import is redundant
        } else if ((info.pkg === m.oldPkg || (m.oldPkg && hasWildcard(text, m.oldPkg))) && !hasImport(text, newFqn) && usesName(text, m.cls)) {
          text = addImport(text, `import ${newFqn};`);
        }
      }
      // the moved class used siblings of its old package without importing them
      if (here && here.oldPkg && newPkgOfFile !== here.oldPkg) {
        for (const c of stay.get(here.oldPkg) ?? []) {
          if (c === here.cls || hasImport(text, `${here.oldPkg}.${c}`) || !usesName(text, c)) continue;
          text = addImport(text, `import ${here.oldPkg}.${c};`);
        }
      }
    }
    if (text !== info.text) plan.set(f, { text, encoding: info.encoding, bom: info.bom });
  }

  // fully qualified names in config files (Spring XML / properties / yaml / factories)
  if (opt.imports) {
    const CFG = new Set(['.xml', '.properties', '.yml', '.yaml', '.factories', '.imports']);
    for (const f of files) {
      if (!CFG.has(path.extname(f).toLowerCase())) continue;
      const tf = await readSmall(f);
      if (!tf) continue;
      let text = tf.text;
      for (const m of moves) {
        if (!m.oldPkg || !m.newPkg) continue;
        const fqn = `${m.oldPkg}.${m.cls}`;
        if (!text.includes(fqn)) continue;
        text = text.replace(new RegExp(`(?<![\\w.])${esc(fqn)}(?![\\w$])`, 'g'), `${m.newPkg}.${m.cls}`);
      }
      if (text !== tf.text) plan.set(f, { text, encoding: tf.encoding, bom: tf.bom });
    }
  }
}
