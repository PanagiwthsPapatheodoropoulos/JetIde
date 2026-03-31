import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Circle, Square, Power, Volume1, Volume2, Camera, ExternalLink } from 'lucide-react';
import { androidCall, androidWsUrl } from '../../store/androidStore';
import { backoff } from '../../utils/backoff';

export const DeviceMirror: React.FC<{ serial: string; hasScrcpy: boolean; notify: (m: string, ms?: number) => void }> = ({ serial, hasScrcpy, notify }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sock = useRef<WebSocket | null>(null);
  const dims = useRef({ w: 0, h: 0 });
  const down = useRef<{ x: number; y: number; t: number } | null>(null);
  const lastWheel = useRef(0);
  const [size, setSize] = useState({ w: 9, h: 16 });
  const [fps, setFps] = useState(5);
  const [err, setErr] = useState('');
  const [actual, setActual] = useState(0);
  const fpsRef = useRef(fps); fpsRef.current = fps;

  useEffect(() => {
    let disposed = false, attempt = 0, retry: any, seq = 0, drawn = 0, frames = 0;
    const meter = setInterval(() => { setActual(frames); frames = 0; }, 1000);
    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(androidWsUrl({ channel: 'mirror', serial }));
      ws.binaryType = 'arraybuffer';
      sock.current = ws;
      ws.onopen = () => { attempt = 0; setErr(''); ws.send(JSON.stringify({ cmd: 'fps', fps: document.hidden ? 0 : fpsRef.current })); };
      ws.onmessage = async (ev) => {
        if (typeof ev.data === 'string') {
          try {
            const m = JSON.parse(ev.data);
            if (m.type === 'meta') { dims.current = { w: m.width, h: m.height }; setSize({ w: m.width, h: m.height }); const c = canvas.current; if (c) { c.width = m.width; c.height = m.height; } }
            else if (m.type === 'error') setErr(m.message);
          } catch { }
          return;
        }
        const my = ++seq;
        try {
          const bmp = await createImageBitmap(new Blob([ev.data], { type: 'image/png' }));
          if (my < drawn || !canvas.current) { bmp.close(); return; }       // latest frame wins
          drawn = my; setErr('');
          canvas.current.getContext('2d')?.drawImage(bmp, 0, 0);
          bmp.close(); frames++;
        } catch { }
      };
      ws.onclose = () => { if (!disposed) retry = setTimeout(connect, backoff(attempt++)); };
      ws.onerror = () => ws.close();
    };
    connect();
    const vis = () => { const w = sock.current; if (w?.readyState === WebSocket.OPEN) w.send(JSON.stringify({ cmd: 'fps', fps: document.hidden ? 0 : fpsRef.current })); };
    document.addEventListener('visibilitychange', vis);
    return () => { disposed = true; clearTimeout(retry); clearInterval(meter); document.removeEventListener('visibilitychange', vis); sock.current?.close(); };
  }, [serial]);

  useEffect(() => { const w = sock.current; if (w?.readyState === WebSocket.OPEN) w.send(JSON.stringify({ cmd: 'fps', fps })); }, [fps]);

  const send = (m: object) => { const w = sock.current; if (w?.readyState === WebSocket.OPEN) w.send(JSON.stringify(m)); };
  const pos = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * dims.current.w), y: Math.round(((e.clientY - r.top) / r.height) * dims.current.h) };
  };
  const key = (code: number) => send({ cmd: 'key', code });

  const btn = 'p-1.5 rounded hover:bg-jb-hover text-jb-textDim hover:text-white';
  return (
    <div className="flex flex-col h-full items-center p-2 gap-2 min-w-0">
      <div className="flex-1 min-h-0 w-full flex items-center justify-center">
        <canvas
          ref={canvas} width={size.w} height={size.h} tabIndex={0}
          style={{ maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto' }}
          className="rounded-lg border-2 border-jb-border bg-black outline-none focus:border-jb-blue cursor-pointer"
          onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); canvas.current?.focus(); down.current = { ...pos(e), t: Date.now() }; }}
          onPointerCancel={() => { down.current = null; }}
          onPointerUp={(e) => {
            const d = down.current; down.current = null;
            if (!d || !dims.current.w) return;
            const p = pos(e); const ms = Date.now() - d.t;
            const moved = Math.hypot(p.x - d.x, p.y - d.y) > dims.current.w * 0.015;
            if (!moved && ms < 450) send({ cmd: 'tap', x: p.x, y: p.y });
            else send({ cmd: 'swipe', x1: d.x, y1: d.y, x2: p.x, y2: p.y, ms: Math.min(Math.max(ms, 60), 1500) });
          }}
          onWheel={(e) => {
            const now = Date.now(); if (now - lastWheel.current < 250 || !dims.current.w) return;
            lastWheel.current = now;
            const { w, h } = dims.current; const dy = e.deltaY > 0 ? -1 : 1;
            send({ cmd: 'swipe', x1: w / 2, y1: h / 2, x2: w / 2, y2: h / 2 + dy * h * 0.3, ms: 220 });
          }}
          onKeyDown={(e) => {
            const map: Record<string, number> = { Backspace: 67, Enter: 66, Tab: 61, Escape: 4, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, Delete: 112 };
            if (map[e.key]) { e.preventDefault(); key(map[e.key]); }
            else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); send({ cmd: 'text', text: e.key }); }
          }}
        />
      </div>
      {err && <div className="text-[11px] text-jb-amber text-center">{err}</div>}
      <div className="flex items-center gap-0.5 shrink-0">
        <button className={btn} title="Back" onClick={() => key(4)}><ArrowLeft className="w-4 h-4" /></button>
        <button className={btn} title="Home" onClick={() => key(3)}><Circle className="w-4 h-4" /></button>
        <button className={btn} title="Recents" onClick={() => key(187)}><Square className="w-3.5 h-3.5" /></button>
        <button className={btn} title="Power" onClick={() => key(26)}><Power className="w-4 h-4" /></button>
        <button className={btn} title="Volume up" onClick={() => key(24)}><Volume2 className="w-4 h-4" /></button>
        <button className={btn} title="Volume down" onClick={() => key(25)}><Volume1 className="w-4 h-4" /></button>
        <button className={btn} title="Screenshot" onClick={() => canvas.current?.toBlob((b) => {
          if (!b) return;
          const a = document.createElement('a'); a.href = URL.createObjectURL(b);
          a.download = `device-${new Date().toISOString().replace(/[:.]/g, '-')}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        })}><Camera className="w-4 h-4" /></button>
        {hasScrcpy && <button className={btn} title="Open in scrcpy (full speed)" onClick={() => androidCall('/api/android/scrcpy', { serial }).catch((e) => notify(`✗ ${e.message}`))}><ExternalLink className="w-4 h-4" /></button>}
        <select value={fps} onChange={(e) => setFps(Number(e.target.value))} className="ml-1 bg-jb-bg border border-jb-border rounded text-[11px] text-white px-1 py-0.5" title="Maximum frame rate">
          {[1, 2, 3, 5, 8, 10].map((f) => <option key={f} value={f}>{f} fps</option>)}
        </select>
        <span className="text-[10.5px] text-jb-textDim ml-1 w-12">{actual} fps</span>
      </div>
    </div>
  );
};