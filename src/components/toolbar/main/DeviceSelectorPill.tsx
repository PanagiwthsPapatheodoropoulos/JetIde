import React, { useEffect, useRef, useState } from 'react';
import { Smartphone, Monitor, Play, RefreshCw, Loader2, Check, ChevronDown } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { androidCall, androidClient, useAndroid, useAndroidRelevant } from '../../../store/androidStore';
import { setActiveBottomTab, setBottomWindowOpen } from '../../../store/layoutStore';
import { promptDialog } from '../../../utils/dialogs';

export const DeviceSelectorPill: React.FC = () => {
  const { workspacePath, notify } = useIDE();
  const s = useAndroid();
  const relevant = useAndroidRelevant();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { androidClient.start(workspacePath); }, [workspacePath]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [open]);
  if (!relevant) return null;

  const sel = s.devices.find((d) => d.serial === s.selected);
  const label = s.booting ? `Starting ${s.booting.replace(/_/g, ' ')}…` : sel ? sel.name : 'No device';
  const runningAvds = new Set(s.devices.map((d) => d.avd).filter(Boolean));
  const stopped = s.avds.filter((a) => !runningAvds.has(a.name));
  const err = (e: any) => notify(`✗ ${e?.message ?? e}`);
  const openPanel = (tab: 'devices' | 'logcat') => { setActiveBottomTab(tab); setBottomWindowOpen(true); setOpen(false); };

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} title="Target device" className="flex items-center gap-1.5 px-2 py-1 rounded bg-jb-sidebar border border-jb-border hover:bg-jb-hover text-white text-[12px] font-medium">
        {s.booting ? <Loader2 className="w-3.5 h-3.5 animate-spin text-jb-amber" /> : <Smartphone className="w-3.5 h-3.5 text-jb-green" />}
        <span className="max-w-[150px] truncate">{label}</span>
        <ChevronDown className="w-2.5 h-2.5 text-jb-textDim" />
      </button>
      {open && (
        <div className="absolute right-0 top-8 w-72 bg-jb-menu border border-jb-border rounded-md shadow-2xl py-1 z-[300] text-[12px] max-h-[70vh] overflow-y-auto">
          {s.env && !s.env.adb && (
            <div className="px-3 py-2 text-jb-amber">
              Android SDK not found.{' '}
              <button className="underline" onClick={async () => {
                const p = await promptDialog('Android SDK folder:');
                if (!p) return;
                try { await androidCall('/api/android/sdk', { path: p }); await androidClient.reloadEnv(); } catch (e) { err(e); }
              }}>Set location…</button>
            </div>
          )}
          <div className="px-3 py-1 text-[10.5px] uppercase tracking-wider text-jb-textDim">Connected devices</div>
          {s.devices.length === 0 && <div className="px-3 py-1.5 text-jb-textDim">None. Plug in a device or start an emulator.</div>}
          {s.devices.map((d) => {
            const ok = d.state === 'device';
            return (
              <button key={d.serial} disabled={!ok} onClick={() => { androidClient.select(d.serial); setOpen(false); }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-jb-selection disabled:opacity-50 disabled:hover:bg-transparent">
                {d.emulator ? <Monitor className="w-3.5 h-3.5 shrink-0" /> : <Smartphone className="w-3.5 h-3.5 shrink-0" />}
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-white">{d.name}</span>
                  <span className="block truncate text-[10.5px] text-jb-textDim">{ok ? `${d.release ? `Android ${d.release}` : ''}${d.sdk ? ` (API ${d.sdk})` : ''} · ${d.transport}${d.booted ? '' : ' · booting'}` : d.state}</span>
                </span>
                {s.selected === d.serial && <Check className="w-3.5 h-3.5 text-jb-green" />}
              </button>
            );
          })}
          {stopped.length > 0 && <div className="px-3 pt-2 pb-1 text-[10.5px] uppercase tracking-wider text-jb-textDim border-t border-jb-border/60 mt-1">Virtual devices</div>}
          {stopped.map((a) => (
            <button key={a.name} onClick={() => { setOpen(false); androidClient.startAvd(a.name).catch(err); }} className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-jb-selection">
              <Play className="w-3.5 h-3.5 text-jb-green shrink-0" />
              <span className="flex-1 min-w-0"><span className="block truncate text-white">{a.display}</span><span className="block text-[10.5px] text-jb-textDim">API {a.api} · {a.abi}</span></span>
            </button>
          ))}
          <div className="border-t border-jb-border/60 mt-1 pt-1">
            <button onClick={() => openPanel('devices')} className="w-full px-3 py-1.5 text-left hover:bg-jb-selection">Device Manager…</button>
            <button onClick={() => openPanel('logcat')} className="w-full px-3 py-1.5 text-left hover:bg-jb-selection">Logcat</button>
            <button onClick={() => { void androidClient.refreshAvds(); void androidClient.reloadEnv(); }} className="w-full px-3 py-1.5 text-left hover:bg-jb-selection flex items-center gap-2"><RefreshCw className="w-3 h-3" />Refresh</button>
          </div>
        </div>
      )}
    </div>
  );
};