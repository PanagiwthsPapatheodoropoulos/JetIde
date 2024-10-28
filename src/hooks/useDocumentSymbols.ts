import { useEffect, useState } from 'react';

export interface DocSymbol { name: string; kind: number; line: number; endLine: number; detail?: string; depth: number }

import { LSP_LANGS } from '../utils/lspLanguages';
const SYMBOL_LANGS = LSP_LANGS;

type Result = DocSymbol[] | null;
const cache = new Map<string, Result>();
const inflight = new Map<string, Promise<Result>>();
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h; };

async function request(path: string, language: string, content: string, workspacePath?: string): Promise<Result> {
  try {
    const res = await fetch('/api/lsp/documentSymbols', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language, filePath: path, code: content, workspacePath }),
    });
    const d = await res.json();
    return d.success ? d.symbols : null;
  } catch { return null; }
}

export function useDocumentSymbols(path?: string, language?: string, content?: string, workspacePath?: string) {
  const [state, setState] = useState<{ path: string; symbols: Result } | null>(null);
  const setSymbols = (symbols: Result) => setState(path ? { path, symbols } : null);
  useEffect(() => {
    if (!path || content === undefined || !language || !SYMBOL_LANGS.has(language)) { setState(null); return; }
    const key = `${path}|${language}|${content.length}|${hash(content)}`;
    const hit = cache.get(key);
    if (hit) { setSymbols(hit); return; }

    let cancelled = false;
    let attempt = 0;
    let timer: any;
    const run = async () => {
      let p = inflight.get(key);                       // Breadcrumbs + Structure share ONE request
      if (!p) { p = request(path, language, content, workspacePath).finally(() => inflight.delete(key)); inflight.set(key, p); }
      const res = await p;
      if (cancelled) return;
      if (res) {
        cache.set(key, res);
        if (cache.size > 50) cache.delete(cache.keys().next().value as string);
        setSymbols(res);
      } else if (++attempt <= 6) {
        timer = setTimeout(run, 1500 * attempt);        // server still booting: retry instead of staying empty forever
      }
    };
    timer = setTimeout(run, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [path, language, content, workspacePath]);
  return state && state.path === path ? state.symbols : null;      // never show another file's outline
}