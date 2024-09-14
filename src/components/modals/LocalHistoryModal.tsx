import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import { History, X, Tag } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { promptDialog } from '../../utils/dialogs';
import { detectLanguage } from '../../utils/language';
import { tabStore } from '../../store/tabStore';
import { MONACO_THEME } from '../../theme/themeManager';

interface Snap { id: string; ts: number; size: number; label?: string }

export const LocalHistoryModal: React.FC<{ file: string; onClose: () => void }> = ({ file, onClose }) => {
  const { reloadTabsFromDisk, flushAutoSaves, tabs, notify } = useIDE();
  const [snaps, setSnaps] = useState<Snap[]>([]);
  const [sel, setSel] = useState('');
  const [old, setOld] = useState('');
  const [cur, setCur] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const name = file.split(/[\\/]/).pop() || file;
  const q = encodeURIComponent(file);

  const load = useCallback(async () => {
    try {
      await flushAutoSaves();
      const d = await (await fetch(`/api/history/list?file=${q}`)).json();
      if (!d.success) throw new Error(d.error || 'Cannot read history');
      setSnaps(d.snapshots);
      setSel((s) => s || d.snapshots[0]?.id || '');
      const live = tabs.find((t) => t.path.replace(/\\/g, '/').toLowerCase() === file.replace(/\\/g, '/').toLowerCase());
      if (live) setCur(tabStore.getContent(live.id));
      else { const r = await (await fetch(`/api/fs/read?path=${q}`)).json(); setCur(r.success ? r.content : ''); }
    } catch (e: any) { setErr(e.message); }
  }, [q]);                      // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!sel) { setOld(''); return; }
    let alive = true;
    fetch(`/api/history/get?file=${q}&id=${sel}`).then((r) => r.json()).then((d) => alive && setOld(d.success ? d.content : '')).catch(() => {});
    return () => { alive = false; };
  }, [sel, q]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const revert = async () => {
    if (!sel || busy) return;
    const t = tabs.find((x) => x.path.replace(/\\/g, '/').toLowerCase() === file.replace(/\\/g, '/').toLowerCase());
    if (t && tabStore.isModified(t.id) && !window.confirm('This file has unsaved edits that will be replaced. Continue?')) return;
    setBusy(true); setErr('');
    try {
      await postJson('/api/history/restore', { file, id: sel });
      await reloadTabsFromDisk([file]);
      notify(`Restored ${name} to the selected revision (the previous state is kept in history)`);
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const label = async () => {
    const l = await promptDialog('Label for the current state:', 'Working version');
    if (!l?.trim()) return;
    try { await postJson('/api/history/label', { file, label: l.trim() }); await load(); } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="fixed inset-0 z-[230] bg-black/70 flex items-center justify-center p-6" onClick={onClose}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={`Local history of ${name}`} className="w-full max-w-6xl h-[85vh] bg-jb-panel border border-jb-border rounded-lg flex flex-col overflow-hidden text-[12.5px]" onClick={(e) => e.stopPropagation()}>
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-4 flex items-center gap-2 shrink-0">
          <History className="w-4 h-4 text-jb-blue" /><span className="font-semibold text-white">Local History: {name}</span>
          <button onClick={onClose} className="ml-auto p-1 hover:bg-jb-hover rounded" title="Close (Esc)"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex flex-1 min-h-0">
          <div className="w-64 border-r border-jb-border overflow-y-auto shrink-0">
            {snaps.length === 0 && <div className="p-3 text-jb-textDim">No revisions yet. A revision is recorded on every save.</div>}
            {snaps.map((s) => (
              <div key={s.id} onClick={() => setSel(s.id)} className={`px-3 py-1.5 cursor-pointer border-b border-jb-border/30 ${sel === s.id ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}>
                <div className="flex items-center gap-1.5">{s.label && <Tag className="w-3 h-3 text-jb-amber shrink-0" />}<span>{new Date(s.ts).toLocaleString()}</span></div>
                <div className="text-[11px] text-jb-textDim truncate">{s.label || `${(s.size / 1024).toFixed(1)} KB`}</div>
              </div>
            ))}
          </div>
          <div className="flex-1 min-w-0 flex flex-col">
            <div className="h-7 px-3 flex items-center text-[11px] text-jb-textDim border-b border-jb-border/60 shrink-0">
              <span className="w-1/2">Selected revision</span><span className="w-1/2 pl-3">Current content</span>
            </div>
            <div className="flex-1 min-h-0">
              {sel ? (
                <DiffEditor key={sel} original={old} modified={cur} language={detectLanguage(name)} theme={MONACO_THEME}
                  options={{ readOnly: true, renderSideBySide: true, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 13 }} />
              ) : <div className="p-6 text-jb-textDim">Select a revision to compare.</div>}
            </div>
          </div>
        </div>
        <div className="h-12 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between shrink-0">
          <span className="text-jb-red">{err}</span>
          <div className="flex gap-2">
            <button onClick={label} className="px-3 py-1.5 rounded border border-jb-border bg-jb-bg hover:bg-jb-hover">Label current state…</button>
            <button disabled={!sel || busy} onClick={revert} className="px-4 py-1.5 rounded bg-jb-blue text-white font-medium disabled:opacity-40">Revert to this revision</button>
          </div>
        </div>
      </div>
    </div>
  );
};
