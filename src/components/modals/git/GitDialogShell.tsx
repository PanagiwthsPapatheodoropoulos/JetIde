import React from 'react';
import { X } from 'lucide-react';

export const inputCls = 'w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-white outline-none focus:border-jb-blue';

export const GitDialogShell: React.FC<{
  title: string;
  okLabel: string;
  okDisabled?: boolean;
  danger?: boolean;
  wide?: boolean;
  onOk: () => void;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, okLabel, okDisabled, danger, wide, onOk, onClose, children }) => (
  <div className="fixed inset-0 bg-black/60 z-[240] flex items-center justify-center p-4" onClick={onClose}>
    <div
      className={`w-full ${wide ? 'max-w-3xl' : 'max-w-md'} bg-jb-panel border border-jb-border rounded-lg shadow-2xl text-jb-text text-[12.5px]`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); else if (e.key === 'Enter' && !okDisabled && (e.target as HTMLElement).tagName !== 'BUTTON') onOk(); }}
    >
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-jb-border bg-jb-sidebar">
        <span className="font-semibold text-white">{title}</span>
        <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover"><X className="w-4 h-4" /></button>
      </div>
      <div className="p-4 space-y-3">{children}</div>
      <div className="px-4 py-2.5 border-t border-jb-border flex justify-end gap-2">
        <button onClick={onClose} className="px-3 py-1.5 rounded hover:bg-jb-hover">Cancel</button>
        <button disabled={okDisabled} onClick={onOk} className={`px-4 py-1.5 rounded text-white font-medium disabled:opacity-40 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-jb-blue hover:bg-blue-600'}`}>{okLabel}</button>
      </div>
    </div>
  </div>
);
