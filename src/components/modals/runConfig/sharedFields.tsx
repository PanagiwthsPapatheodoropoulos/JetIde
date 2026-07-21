import React, { useState } from 'react';
import { Folder } from 'lucide-react';
import { RunConfig } from '../../../types/ide';
import { INPUT, joinTokens, splitTokens } from './migrateLegacy';

// ----------------------------------------------------------------------------- small UI pieces
export const Row: React.FC<{ label: string; top?: boolean; children: React.ReactNode }> = ({ label, top, children }) => (
  <div className={`flex gap-2 ${top ? 'items-start' : 'items-center'}`}>
    <label className={`text-jb-textMuted w-28 text-right shrink-0 ${top ? 'pt-1' : ''}`}>{label}</label>
    <div className="flex-1 min-w-0">{children}</div>
  </div>
);

export const Check: React.FC<{ label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }> = ({ label, checked, onChange, title }) => (
  <label className="flex items-center gap-1.5 cursor-pointer text-jb-text" title={title}>
    <input type="checkbox" className="accent-jb-blue" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span>{label}</span>
  </label>
);

export const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <div className="space-y-2.5 pt-3 border-t border-jb-border/60">
    <div className="flex items-baseline gap-2">
      <span className="text-white font-semibold text-[13px]">{title}</span>
      {hint && <span className="text-[11px] text-jb-textDim">{hint}</span>}
    </div>
    {children}
  </div>
);

export const PathInput: React.FC<{ value: string; onChange: (v: string) => void; onBrowse?: () => void; placeholder?: string }> = ({ value, onChange, onBrowse, placeholder }) => (
  <div className="flex gap-1.5">
    <input type="text" className={INPUT} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    {onBrowse && (
      <button type="button" onClick={onBrowse} title="Browse" className="px-2.5 py-1 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text shrink-0">
        <Folder className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

export const ArgsInput: React.FC<{ value: string[]; onChange: (a: string[]) => void }> = ({ value, onChange }) => {
  const [text, setText] = useState(() => joinTokens(value));
  return <input type="text" className={INPUT} value={text} onChange={(e) => { setText(e.target.value); onChange(splitTokens(e.target.value)); }} />;
};

export interface EditorProps {
  cfg: RunConfig;
  set: (f: Partial<RunConfig>) => void;
  pickDir: (start?: string) => Promise<string | null>;
  pickFile: () => Promise<string | null>;
}

export const WorkDir: React.FC<EditorProps> = ({ cfg, set, pickDir }) => (
  <Row label="Working dir:">
    <PathInput value={cfg.cwd} onChange={(v) => set({ cwd: v })} onBrowse={async () => { const p = await pickDir(cfg.cwd || undefined); if (p) set({ cwd: p }); }} />
  </Row>
);
