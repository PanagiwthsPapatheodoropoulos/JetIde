import React, { useState } from 'react';
import { Play, Square, Trash2, Plus, RefreshCw, Smartphone, Monitor, Wifi, RotateCcw } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { androidCall, androidClient, useAndroid } from '../../store/androidStore';
import { confirmDialog, promptDialog } from '../../utils/dialogs';
import { DeviceMirror } from './DeviceMirror';

export const DevicesView: React.FC = () => {
  const { notify } = useIDE();
  const s = useAndroid();
  const [creating, setCreating] = useState(false);
  const [images, setImages] = useState<Array<{ id: string; api: string; tag: string; abi: string }>>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [image, setImage] = useState('');
  const [profile, setProfile] = useState('');
  const [busy, setBusy] = useState(false);
  const err = (e: any) => notify(`✗ ${e?.message ?? e}`);
  const running = new Set(s.devices.map((d) => d.avd).filter(Boolean));
  const sel = s.devices.find((d) => d.serial === s.selected && d.state === 'device');
  const run = async (fn: () => Promise<unknown>, ok?: string) => { try { await fn(); if (ok) notify(ok, 2500); } catch (e) { err(e); } finally { void androidClient.refreshAvds(); } };

  const openCreate = async () => {
    try {
      const d = await androidCall('/api/android/avd/images');
      setImages(d.images); setProfiles(d.devices);
      setImage(d.images[0]?.id ?? ''); setProfile(d.devices.find((x: string) => /^pixel_[0-9]+$/.test(x)) ?? d.devices[0] ?? '');
      setName('Pixel_API_' + (d.images[0]?.api ?? '')); setCreating(true);
    } catch (e) { err(e); }
  };
  const btn = 'p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white';
  const field = 'w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-[12px] text-white outline-none focus:border-jb-blue';

  return (
    <div className="flex h-full w-full bg-jb-bg text-[12px] font-sans select-none">
      <div className="w-72 border-r border-jb-border overflow-y-auto shrink-0">
        <div className="flex items-center justify-between px-2 py-1 border-b border-jb-border/60 bg-jb-sidebar">
          <span className="text-[10.5px] uppercase font-semibold text-jb-textDim">Device Manager</span>
          <span className="flex gap-0.5">
            <button className={btn} title="Create virtual device" onClick={openCreate}><Plus className="w-3.5 h-3.5" /></button>
            <button className={btn} title="Connect over Wi-Fi (host:port)" onClick={async () => { const a = await promptDialog('Device address (host:port):'); if (a) run(() => androidCall('/api/android/connect', { address: a.trim() }), 'Connected'); }}><Wifi className="w-3.5 h-3.5" /></button>
            <button className={btn} title="Pair with code (Android 11+ wireless debugging)" onClick={async () => {
              const a = await promptDialog('Pairing address (host:port) shown on the device:'); if (!a) return;
              const c = await promptDialog('6-digit pairing code:'); if (!c) return;
              run(() => androidCall('/api/android/pair', { address: a.trim(), code: c.trim() }), 'Paired. Now use "Connect over Wi-Fi" with the device\'s connect port.');
            }}><span className="text-[10px] font-bold">P</span></button>
            <button className={btn} title="Refresh" onClick={() => { void androidClient.refreshAvds(); void androidClient.reloadEnv(); }}><RefreshCw className="w-3.5 h-3.5" /></button>
          </span>
        </div>
        {s.env && !s.env.adb && <div className="p-3 text-jb-amber">adb not found. Install the Android SDK platform-tools, or set the SDK location from the device pill in the toolbar.</div>}
        <div className="px-2 pt-2 pb-1 text-[10.5px] uppercase text-jb-textDim">Connected</div>
        {s.devices.length === 0 && <div className="px-3 py-1 text-jb-textDim">No devices</div>}
        {s.devices.map((d) => (
          <div key={d.serial} onClick={() => d.state === 'device' && androidClient.select(d.serial)}
            className={`px-2 py-1.5 flex items-center gap-2 cursor-pointer ${s.selected === d.serial ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}>
            {d.emulator ? <Monitor className="w-3.5 h-3.5 shrink-0" /> : <Smartphone className="w-3.5 h-3.5 shrink-0" />}
            <span className="flex-1 min-w-0">
              <span className="block truncate">{d.name}</span>
              <span className="block truncate text-[10.5px] text-jb-textDim">{d.state === 'device' ? `${d.serial} · API ${d.sdk || '?'}${d.booted ? '' : ' · booting'}` : `${d.serial} · ${d.state}`}</span>
            </span>
            {d.emulator && <button className={btn} title="Stop emulator" onClick={(e) => { e.stopPropagation(); run(() => androidCall('/api/android/avd/stop', { serial: d.serial })); }}><Square className="w-3.5 h-3.5 text-jb-red" /></button>}
            {d.transport === 'wifi' && <button className={btn} title="Disconnect" onClick={(e) => { e.stopPropagation(); run(() => androidCall('/api/android/connect', { address: d.serial })); }} style={{ display: 'none' }} />}
          </div>
        ))}
        <div className="px-2 pt-3 pb-1 text-[10.5px] uppercase text-jb-textDim">Virtual devices</div>
        {s.avds.length === 0 && <div className="px-3 py-1 text-jb-textDim">None. Use + to create one.</div>}
        {s.avds.map((a) => {
          const on = running.has(a.name);
          return (
            <div key={a.name} className="px-2 py-1.5 flex items-center gap-2 hover:bg-jb-hover">
              <Monitor className="w-3.5 h-3.5 shrink-0" />
              <span className="flex-1 min-w-0"><span className="block truncate">{a.display}</span><span className="block text-[10.5px] text-jb-textDim">API {a.api} · {a.abi}{a.playStore ? ' · Play' : ''}</span></span>
              {!on && <>
                <button className={btn} title="Start" onClick={() => run(() => androidClient.startAvd(a.name))}><Play className="w-3.5 h-3.5 text-jb-green" /></button>
                <button className={btn} title="Cold boot (ignore snapshot)" onClick={() => run(() => androidClient.startAvd(a.name, { coldBoot: true }))}><RotateCcw className="w-3.5 h-3.5" /></button>
                <button className={btn} title="Wipe data and start" onClick={async () => { if (await confirmDialog({ title: 'Wipe data', message: `Erase all data of "${a.display}" and start it?`, okText: 'Wipe & Start', danger: true })) run(() => androidClient.startAvd(a.name, { wipeData: true })); }}><span className="text-[10px] font-bold">W</span></button>
                <button className={btn} title="Delete" onClick={async () => { if (await confirmDialog({ title: 'Delete virtual device', message: `Delete "${a.display}"? This cannot be undone.`, okText: 'Delete', danger: true })) run(() => androidCall('/api/android/avd/delete', { name: a.name }), 'Deleted'); }}><Trash2 className="w-3.5 h-3.5 text-jb-red" /></button>
              </>}
              {on && <span className="text-[10.5px] text-jb-green">running</span>}
            </div>
          );
        })}
      </div>

      <div className="flex-1 min-w-0">
        {sel ? <DeviceMirror key={sel.serial} serial={sel.serial} hasScrcpy={!!s.env?.scrcpy} notify={notify} />
          : <div className="h-full flex items-center justify-center text-jb-textDim">Select a connected device to mirror and control it.</div>}
      </div>

      {creating && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[260]" onClick={() => setCreating(false)}>
          <div className="w-[420px] bg-jb-panel border border-jb-border rounded-lg p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="text-white font-semibold text-[13px]">Create virtual device</div>
            {images.length === 0 ? (
              <div className="text-jb-amber text-[12px]">No system image is installed. Install one first, for example:<pre className="mt-1 p-2 bg-jb-bg rounded text-jb-text select-text whitespace-pre-wrap">sdkmanager "system-images;android-34;google_apis;x86_64"</pre></div>
            ) : (<>
              <label className="block space-y-1"><span className="text-jb-textDim">Name</span><input className={field} value={name} onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_.-]/g, ''))} /></label>
              <label className="block space-y-1"><span className="text-jb-textDim">System image</span>
                <select className={field} value={image} onChange={(e) => setImage(e.target.value)}>{images.map((i) => <option key={i.id} value={i.id}>API {i.api} · {i.tag} · {i.abi}</option>)}</select></label>
              <label className="block space-y-1"><span className="text-jb-textDim">Device profile</span>
                <select className={field} value={profile} onChange={(e) => setProfile(e.target.value)}>{profiles.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
            </>)}
            <div className="flex justify-end gap-2">
              <button onClick={() => setCreating(false)} className="px-3 py-1 rounded border border-jb-border text-jb-textDim hover:text-white">Cancel</button>
              <button disabled={busy || !name || !image} className="px-3 py-1 rounded bg-jb-blue text-white disabled:opacity-50"
                onClick={async () => { setBusy(true); try { await androidCall('/api/android/avd/create', { name, image, device: profile || undefined }); setCreating(false); notify('Virtual device created', 2500); void androidClient.refreshAvds(); } catch (e) { err(e); } finally { setBusy(false); } }}>
                {busy ? 'Creating…' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};