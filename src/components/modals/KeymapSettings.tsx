import React, { useEffect, useState } from 'react';
import {
  DEFAULT_ACTIONS,
  comboFromEvent,
  effectiveCombo,
  resetKeymap,
  setCombo,
  defaultCombo,
  applyKeymapPreset,
  detectActivePreset,
} from '../../utils/keymap';

export const KeymapSettings: React.FC = () => {
  const [, tick] = useState(0);
  const [q, setQ] = useState('');
  const [capturing, setCapturing] = useState<string | null>(null);

  useEffect(() => {
    const on = () => tick((n) => n + 1);
    window.addEventListener('jetide:keymap-changed', on);
    return () => window.removeEventListener('jetide:keymap-changed', on);
  }, []);
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key === 'Escape') { setCapturing(null); return; }
      const c = comboFromEvent(e);
      if (c) { setCombo(capturing, c); setCapturing(null); }
    };
    window.addEventListener('keydown', onKey, true);          // capture phase: runs before the app's global shortcuts
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing]);

  const rows = DEFAULT_ACTIONS.filter((a) => `${a.label} ${a.group} ${effectiveCombo(a.id)}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(rows.map((r) => r.group))];
  const conflict = (id: string, c: string) => !!c && DEFAULT_ACTIONS.some((o) => o.id !== id && effectiveCombo(o.id) === c);
  const activePreset = detectActivePreset();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between border-b border-jb-border pb-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[14px] font-semibold text-white">Keymap</h3>
          <select
            value={activePreset}
            onChange={(e) => {
              const val = e.target.value as 'jetbrains' | 'vscode';
              if (val === 'jetbrains' || val === 'vscode') applyKeymapPreset(val);
            }}
            className="bg-jb-bg border border-jb-border rounded px-2 py-0.5 text-[11.5px] text-white outline-none focus:border-jb-blue"
          >
            <option value="jetbrains">JetBrains (Default)</option>
            <option value="vscode">VS Code</option>
            {activePreset === 'custom' && <option value="custom">Custom</option>}
          </select>
        </div>
        <button onClick={resetKeymap} className="px-2.5 py-1 text-[11.5px] bg-jb-bg hover:bg-jb-hover border border-jb-border rounded">Reset all</button>
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search actions or shortcuts" className="w-full bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white outline-none focus:border-jb-blue" />
      {groups.map((g) => (
        <div key={g}>
          <div className="text-[11px] uppercase font-semibold text-jb-textDim mb-1">{g}</div>
          <div className="border border-jb-border rounded divide-y divide-jb-border/50">
            {rows.filter((r) => r.group === g).map((a) => {
              const c = effectiveCombo(a.id);
              return (
                <div key={a.id} className="flex items-center gap-2 px-3 py-1.5 text-[12.5px]">
                  <span className="flex-1 truncate">{a.label}</span>
                  <kbd className={`px-2 py-0.5 rounded border text-[11px] font-mono min-w-[90px] text-center ${capturing === a.id ? 'border-jb-blue text-jb-blue animate-pulse' : conflict(a.id, c) ? 'border-jb-amber text-jb-amber' : 'border-jb-border text-white'}`}>
                    {capturing === a.id ? 'press keys… (Esc)' : c || '—'}
                  </kbd>
                  <button onClick={() => setCapturing(a.id)} className="text-jb-blue hover:underline text-[11.5px]">Edit</button>
                  <button onClick={() => setCombo(a.id, '')} className="text-jb-textDim hover:text-white text-[11.5px]">Clear</button>
                  {c !== defaultCombo(a.id) && <button onClick={() => setCombo(a.id, defaultCombo(a.id))} className="text-jb-textDim hover:text-white text-[11.5px]">Reset</button>}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      <p className="text-[11px] text-jb-textDim">Amber = same shortcut used by another action. Shortcuts that live inside the code editor itself (Ctrl+D, Ctrl+Y, Alt+Enter…) are fixed.</p>
    </div>
  );
};