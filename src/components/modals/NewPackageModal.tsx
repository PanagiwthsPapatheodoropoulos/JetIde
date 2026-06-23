import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useIDE } from '../../context/IDEContext';

interface NewPackageModalProps {
  isOpen: boolean;
  targetDir: string;
  onClose: () => void;
}

export const NewPackageModal: React.FC<NewPackageModalProps> = ({ isOpen, targetDir, onClose }) => {
  const { refreshTree } = useIDE();
  const [value, setValue] = useState('');
  const [parent, setParent] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setValue(''); setErr(''); setBusy(false); setParent('');
    let alive = true;
    fetch(`/api/java/detect-package?dir=${encodeURIComponent(targetDir)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        const p = d.success && d.package ? d.package : '';
        setParent(p);
        setValue(p ? `${p}.` : '');
        setTimeout(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 20);
      })
      .catch(() => inputRef.current?.focus());
    return () => { alive = false; };
  }, [isOpen, targetDir]);

  if (!isOpen) return null;

  const submit = async () => {
    let rel = value.trim().replace(/^\.+|\.+$/g, '');
    if (parent && (rel === parent || rel.startsWith(parent + '.'))) rel = rel.slice(parent.length).replace(/^\./, '');
    if (!rel || busy) return;
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/fs/create-package', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetDir, packageName: rel }),
      });
      const d = await res.json();
      if (d.success) { await refreshTree(); onClose(); } else setErr(d.error || 'Failed to create package');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4 font-sans select-none" onMouseDown={onClose}>
      <div className="w-[420px] bg-jb-panel border border-jb-border rounded-lg shadow-2xl overflow-hidden text-jb-text select-none text-[13px]" onMouseDown={(e) => e.stopPropagation()}>
        <div className="h-8 flex items-center justify-center bg-jb-sidebar text-jb-textMuted border-b border-jb-border">New Package</div>
        <div className="px-3 py-2">
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void submit(); }
              else if (e.key === 'Escape') onClose();
            }}
            className="w-full bg-transparent outline-none text-white font-mono placeholder:text-jb-textDim"
            placeholder="com.example.package"
          />
        </div>
        {err && <div className="px-3 py-1.5 border-t border-jb-border text-[11.5px] text-jb-red">{err}</div>}
      </div>
    </div>,
    document.body
  );
};