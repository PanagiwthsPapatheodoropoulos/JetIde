import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { SearchAddon } from '@xterm/addon-search';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { getTerminalTheme } from '../../../theme/themeManager';
import {
  attachLinks,
  TerminalSessionProps,
  termFont,
  useTerminalFont,
} from './terminalUtils';

function cssHex(varName: string, fallback: string): string {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    const parts = raw.split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every((n) => !Number.isNaN(n))) {
      return '#' + parts.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  return fallback;
}

const getSearchDeco = () => ({
  matchBackground: cssHex('--jb-hover', '#515c6a'),
  matchBorder: cssHex('--jb-border', '#515c6a'),
  matchOverviewRuler: cssHex('--jb-amber', '#d18616'),
  activeMatchBackground: cssHex('--jb-blue', '#a8ac94'),
  activeMatchBorder: cssHex('--jb-amber', '#e2b93d'),
  activeMatchColorOverviewRuler: cssHex('--jb-blue', '#a8ac94'),
});

/** VS Code style find widget: search is scoped to THIS terminal's buffer only. */
const TerminalSearchBar: React.FC<{ search: React.MutableRefObject<SearchAddon | null>; tick: number; onClose: () => void }> = ({ search, tick, onClose }) => {
  const [q, setQ] = useState('');
  const [cs, setCs] = useState(false);
  const [re, setRe] = useState(false);
  const [ww, setWw] = useState(false);
  const [miss, setMiss] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [tick]);

  const opts = (incremental = false) => ({ caseSensitive: cs, regex: re, wholeWord: ww, incremental, decorations: getSearchDeco() });
  const find = (dir: 1 | -1, text = q, incremental = false) => {
    if (!text) { search.current?.clearDecorations(); setMiss(false); return; }
    const ok = dir === 1 ? search.current?.findNext(text, opts(incremental)) : search.current?.findPrevious(text, opts(incremental));
    setMiss(!ok);
  };
  useEffect(() => { find(1); /* eslint-disable-next-line */ }, [cs, re, ww]);

  const tgl = (on: boolean) => `px-1.5 h-5 rounded text-[11px] font-mono ${on ? 'bg-jb-blue text-white' : 'text-jb-textMuted hover:bg-jb-hover hover:text-white'}`;
  return (
    <div className="absolute top-1.5 right-4 z-20 flex items-center gap-1 bg-jb-menu border border-jb-border rounded shadow-xl px-1.5 py-1 font-sans text-[12px]">
      <input
        ref={input}
        value={q}
        placeholder="Find"
        onChange={(e) => { setQ(e.target.value); find(1, e.target.value, true); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? -1 : 1); }
          else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        }}
        className={`w-44 bg-jb-bg border rounded px-1.5 py-0.5 text-white outline-none ${miss ? 'border-jb-red' : 'border-jb-border focus:border-jb-blue'}`}
      />
      <button title="Match Case" onClick={() => setCs((v) => !v)} className={tgl(cs)}>Aa</button>
      <button title="Match Whole Word" onClick={() => setWw((v) => !v)} className={tgl(ww)}>ab</button>
      <button title="Use Regular Expression" onClick={() => setRe((v) => !v)} className={tgl(re)}>.*</button>
      <button title="Previous (Shift+Enter)" onClick={() => find(-1)} className="p-0.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"><ChevronUp className="w-3.5 h-3.5" /></button>
      <button title="Next (Enter)" onClick={() => find(1)} className="p-0.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"><ChevronDown className="w-3.5 h-3.5" /></button>
      <button title="Close (Esc)" onClick={onClose} className="p-0.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"><X className="w-3.5 h-3.5" /></button>
    </div>
  );
};

export const PtyTerminalSession: React.FC<TerminalSessionProps> = ({
  id, isActive, workspacePath, shell, cwd, registerClearHandler, unregisterClearHandler, onBusy,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTick, setSearchTick] = useState(0);
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  const glCtl = useRef<{ enable(): void; disable(): void } | null>(null);
  useTerminalFont(termRef, fitRef);

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      theme: getTerminalTheme(),
      ...termFont(),
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    searchRef.current = search;
    term.open(containerRef.current);
    const linkCwd = cwd || workspacePath;
    attachLinks(term, linkCwd);
    let disposed = false;
    let gl: WebglAddon | null = null;
    // browsers cap live WebGL contexts (~16): only the visible tab owns one, hidden tabs fall back to the DOM renderer
    const enableGl = () => {
      if (gl || disposed) return;
      const el = containerRef.current;
      if (!el || !el.isConnected || el.offsetWidth === 0) return;     // WebGL can only start in a visible container
      try {
        const g = new WebglAddon();
        g.onContextLoss(() => { if (disposed) return; try { g.dispose(); } catch {} if (gl === g) gl = null; });
        term.loadAddon(g);
        gl = g;
      } catch { gl = null; /* DOM renderer */ }
    };
    const disableGl = () => { try { gl?.dispose(); } catch {} gl = null; };
    glCtl.current = { enable: enableGl, disable: disableGl };
    termRef.current = term;
    fitRef.current = fit;
    const safeFit = () => {
      if (disposed) return;
      const el = containerRef.current;
      if (!el || !el.isConnected || el.offsetWidth === 0) return;
      if (activeRef.current) enableGl();
      try { fit.fit(); } catch {}
    };
    safeFit();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ shell, cols: String(term.cols), rows: String(term.rows) });
    const startDir = cwd || workspacePath;
    if (startDir) q.set('cwd', startDir);
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/pty?${q}`);

    let typed = false;
    let quiet: any = null;
    const earlyQueue: string[] = [];
    ws.onopen = () => {
      while (earlyQueue.length) {
        const msg = earlyQueue.shift();
        if (msg && ws.readyState === WebSocket.OPEN) ws.send(msg);
      }
    };
    ws.onmessage = (ev) => {
      let m: any;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'data') {
        term.write(m.data);
        if (typed) {          // after the user ran something: refresh git/tree once the output goes quiet
          clearTimeout(quiet);
          quiet = setTimeout(() => { typed = false; window.dispatchEvent(new CustomEvent('jetide:git-refresh')); }, 1500);
        }
      } else if (m.type === 'busy') onBusy?.(id, !!m.busy);
      else if (m.type === 'exit') { onBusy?.(id, false); term.write(`\r\n\x1b[2m[process exited with code ${m.code}]\x1b[0m\r\n`); }
      else if (m.type === 'error') term.write(`\r\n\x1b[31m${m.message}\x1b[0m\r\n`);
    };
    ws.onclose = () => term.write('\r\n\x1b[2m[terminal closed - open a new one with +]\x1b[0m\r\n');

    const dataSub = term.onData((d) => {
      if (d.includes('\r')) typed = true;
      const msg = JSON.stringify({ type: 'input', data: d });
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
      else if (ws.readyState === WebSocket.CONNECTING && earlyQueue.length < 500) earlyQueue.push(msg);
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      // Ctrl+F: search INSIDE this terminal only (never the editor / project)
      if (mod && !e.shiftKey && !e.altKey && k === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        setSearchTick((t) => t + 1);
        return false;
      }
      // Ctrl+C with a selection copies; without a selection it falls through and sends ^C (SIGINT) to the running process
      if (mod && k === 'c' && (term.hasSelection() || e.shiftKey)) {
        e.preventDefault();
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
        return false;
      }
      if (mod && e.shiftKey && k === 'v') {
        e.preventDefault();
        void navigator.clipboard.readText().then((t) => term.paste(t)).catch(() => {});
        return false;
      }
      return true;
    });

    registerClearHandler(id, () => term.clear());
    const ro = new ResizeObserver(safeFit);
    ro.observe(containerRef.current);
    const onTheme = () => { term.options.theme = getTerminalTheme(); };
    window.addEventListener('jetide:theme-changed', onTheme);

    return () => {
      disposed = true;
      unregisterClearHandler(id);
      window.removeEventListener('jetide:theme-changed', onTheme);
      ro.disconnect();
      try { dataSub.dispose(); resizeSub.dispose(); } catch {}
      ws.onclose = null;
      ws.onmessage = null;
      try { ws.close(); } catch {}
      clearTimeout(quiet);
      try { gl?.dispose(); } catch {}                // addon BEFORE the terminal
      gl = null;
      termRef.current = null;
      fitRef.current = null;
      try { term.dispose(); } catch {}
    };
  }, [id, shell, cwd]);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (isActive) { glCtl.current?.enable(); fitRef.current?.fit(); termRef.current?.focus(); }
        else glCtl.current?.disable();
      } catch {}
    }, isActive ? 50 : 0);
    return () => clearTimeout(t);
  }, [isActive]);

  return (
    <div className={`relative w-full h-full ${isActive ? 'block' : 'hidden'}`}>
      <div ref={containerRef} className="w-full h-full p-1 overflow-hidden" />
      {searchOpen && (
        <TerminalSearchBar
          search={searchRef}
          tick={searchTick}
          onClose={() => { searchRef.current?.clearDecorations(); setSearchOpen(false); termRef.current?.focus(); }}
        />
      )}
    </div>
  );
};
