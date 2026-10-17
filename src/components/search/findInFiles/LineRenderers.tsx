import React, { useLayoutEffect, useRef } from 'react';
import { colorizeLine, highlightIn } from '../../../utils/syntaxColor';

export interface GrepMatch {
  filePath?: string;
  file?: string;
  line: number;
  column?: number;
  lineContent?: string;
  content?: string;
  relPath?: string;
  preview?: string;
}

export interface StagedReplaceFile {
  filePath: string;
  relPath: string;
  count: number;
  samples: Array<{ line: number; before: string; after: string }>;
  on: boolean;
}

export const buildMatcher = (q: string, isRegex: boolean, cs: boolean): RegExp | null => {
  if (!q) return null;
  try { return new RegExp(isRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? 'g' : 'gi'); } catch { return null; }
};

export const ColorizedLine = React.memo(function ColorizedLine({ text, lang, re }: { text: string; lang: string; re: RegExp | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    el.textContent = text;                       // instant plain text, upgraded to coloured HTML a moment later
    highlightIn(el, re, false);
    void colorizeLine(text, lang).then((html) => {
      if (!alive || !html) return;
      el.innerHTML = html;
      highlightIn(el, re, false);
    });
    return () => { alive = false; };
  }, [text, lang, re]);
  return <span ref={ref} className="block overflow-hidden text-ellipsis" style={{ whiteSpace: 'pre' }} />;
});

export const HtmlLine = React.memo(function HtmlLine({ html, text, re, boxed }: { html?: string; text: string; re: RegExp | null; boxed?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (html) el.innerHTML = html; else el.textContent = text;
    if (re && new RegExp(re.source, re.flags.replace('g', '')).test(text)) highlightIn(el, re, !!boxed);
  }, [html, text, re, boxed]);
  return <span ref={ref} style={{ whiteSpace: 'pre' }} />;
});
