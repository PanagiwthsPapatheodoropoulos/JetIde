import React from 'react';
import { Puzzle } from 'lucide-react';

export interface Ext {
  id: string; namespace: string; name: string; displayName: string; description: string; version: string;
  downloads?: number; rating?: number; icon?: string; license?: string;
  themes?: Array<{ id: string; name: string; type: string }>;
  iconThemes?: Array<{ id: string; label: string }>;
  snippets?: unknown[]; languages?: string[]; grammars?: number;
}

export const fmt = (n = 0) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));

export const openLink = (u: string) => {
  let url: URL;
  try { url = new URL(u); } catch { return; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  void fetch('/api/env/open-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: url.href }) }).catch(() => {});
};

export const Icon: React.FC<{ src?: string; size?: number }> = ({ src, size = 40 }) =>
  src ? <img src={src} alt="" style={{ width: size, height: size }} className="rounded object-contain shrink-0 bg-jb-bg" />
      : <div style={{ width: size, height: size }} className="rounded bg-jb-blue/15 text-jb-blue flex items-center justify-center shrink-0"><Puzzle className="w-1/2 h-1/2" /></div>;

// ---------------- minimal, dependency-free markdown renderer for README files ----------------
export const Markdown: React.FC<{ text: string; base: string; allowRemoteImages?: boolean; resolve?: (u: string) => string }> = ({ text, base, allowRemoteImages = true, resolve }) => {
  const abs = (u: string) => (/^(https?:|data:)/i.test(u) ? u : resolve ? resolve(u) : base + u.replace(/^\.?\//, ''));
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<img[^>]*?src=["']([^"']+)["'][^>]*>/gi, '![]($1)').replace(/<\/?(?!code|pre)[a-z][^>]*>/gi, '');
  const inline = (s: string, k: string): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    const re = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)|\[([^\]]+)\]\(([^)\s]+)[^)]*\)|`([^`]+)`|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\n]+)\*(?![\w*])/g;
    let last = 0, m: RegExpExecArray | null, i = 0;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const key = `${k}-${i++}`;
      if (m[2]) {
        const remote = /^(https?:)?\/\//i.test(m[2]);
        out.push(!allowRemoteImages && remote
          ? <span key={key} className="text-jb-textDim italic">[remote image blocked]</span>
          : <img key={key} src={abs(m[2])} alt={m[1]} referrerPolicy="no-referrer" className="inline-block max-w-full align-middle" />);
      }
      else if (m[4]) out.push(<a key={key} href="#" onClick={(e) => { e.preventDefault(); if (/^https?:/i.test(m![4])) openLink(m![4]); }} className="text-jb-blue hover:underline">{m[3]}</a>);
      else if (m[5]) out.push(<code key={key} className="px-1 rounded bg-jb-sidebar font-mono text-[12px]">{m[5]}</code>);
      else if (m[6]) out.push(<strong key={key} className="text-white">{m[6]}</strong>);
      else if (m[7]) out.push(<em key={key}>{m[7]}</em>);
      last = m.index + m[0].length;
    }
    out.push(s.slice(last));
    return out;
  };
  const lines = clean.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0, n = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf: string[] = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(<pre key={n++} className="my-2 p-3 rounded bg-jb-sidebar border border-jb-border overflow-x-auto font-mono text-[12px] text-jb-text">{buf.join('\n')}</pre>);
    } else if (/^#{1,6}\s/.test(l)) {
      const lvl = l.match(/^#+/)![0].length;
      blocks.push(<div key={n++} className={`font-semibold text-white mt-4 mb-2 ${lvl === 1 ? 'text-[20px] border-b border-jb-border pb-1' : lvl === 2 ? 'text-[16px] border-b border-jb-border/60 pb-1' : 'text-[14px]'}`}>{inline(l.replace(/^#+\s*/, ''), `h${n}`)}</div>);
      i++;
    } else if (/^\s*([-*+]|\d+\.)\s/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*+]|\d+\.)\s/, ''));
      blocks.push(<ul key={n++} className="list-disc pl-6 my-2 space-y-0.5">{items.map((it, j) => <li key={j}>{inline(it, `l${n}-${j}`)}</li>)}</ul>);
    } else if (/^\|/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) { if (!/^\|[\s:|-]+\|?$/.test(lines[i])) rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim())); i++; }
      blocks.push(
        <div key={n++} className="my-2 overflow-x-auto"><table className="text-[12px] border-collapse">
          {rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => (ri === 0
            ? <th key={ci} className="border border-jb-border px-2 py-1 bg-jb-sidebar text-left">{inline(c, `t${n}-${ri}-${ci}`)}</th>
            : <td key={ci} className="border border-jb-border px-2 py-1">{inline(c, `t${n}-${ri}-${ci}`)}</td>))}</tr>)}
        </table></div>);
    } else if (/^>\s?/.test(l)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push(<div key={n++} className="my-2 pl-3 border-l-2 border-jb-blue/60 text-jb-textMuted">{inline(buf.join(' '), `q${n}`)}</div>);
    } else if (/^---+\s*$/.test(l)) { blocks.push(<hr key={n++} className="my-3 border-jb-border" />); i++; }
    else if (!l.trim()) i++;
    else {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*+]|\d+\.)\s|\||>)/.test(lines[i])) buf.push(lines[i++]);
      blocks.push(<p key={n++} className="my-2 leading-relaxed">{inline(buf.join(' '), `p${n}`)}</p>);
    }
  }
  return <div className="text-[13px] text-jb-text">{blocks}</div>;
};
