import React from 'react';
import { joinPath, isAbsolute } from './paths';

// "https://…"   |   "src/Foo.java:12:5"   |   "C:\x\Foo.cs:12"   |   "Foo.ts(12,5)"
const SRC = String.raw`(https?:\/\/[^\s<>"')\]]+)|((?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?(?:[\w@.+~-]+[\\/])*[\w@.+~-]+\.[A-Za-z0-9]{1,8})(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\))`;

export interface FoundLink { index: number; length: number; url?: string; file?: string; line?: number; col?: number }

export function findLinks(text: string): FoundLink[] {
  if (text.length > 2000) return [];                    // minified / binary-ish output: not worth the regex
  const out: FoundLink[] = [];
  for (const m of text.matchAll(new RegExp(SRC, 'g'))) {
    if (m[1]) out.push({ index: m.index!, length: m[0].length, url: m[1] });
    else out.push({ index: m.index!, length: m[0].length, file: m[2], line: Number(m[3] ?? m[5]), col: Number(m[4] ?? m[6] ?? 1) });
  }
  return out;
}

export function openLocation(file: string, line: number, col: number, cwd: string): void {
  const abs = isAbsolute(file) ? file : joinPath(cwd || '.', file);
  window.dispatchEvent(new CustomEvent('jetide:open-definition', { detail: { filePath: abs, line, column: col } }));   // handled by the editor
}

export function openUrl(url: string): void {
  void fetch('/api/env/open-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
}

export function linkify(text: string, cwd: string, keyPrefix = 'l'): React.ReactNode[] {
  const links = findLinks(text);
  if (!links.length) return [text];
  const out: React.ReactNode[] = [];
  let last = 0;
  links.forEach((l, i) => {
    if (l.index > last) out.push(text.slice(last, l.index));
    const label = text.slice(l.index, l.index + l.length);
    out.push(
      <a
        key={`${keyPrefix}${i}`}
        href="#"
        onClick={(e) => { e.preventDefault(); if (l.url) openUrl(l.url); else openLocation(l.file!, l.line!, l.col!, cwd); }}
        className="underline decoration-dotted underline-offset-2 hover:text-jb-blue cursor-pointer"
      >{label}</a>
    );
    last = l.index + l.length;
  });
  if (last < text.length) out.push(text.slice(last));
  return out;
}
