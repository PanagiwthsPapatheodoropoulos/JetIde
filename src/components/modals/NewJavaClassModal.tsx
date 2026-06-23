import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useIDE } from '../../context/IDEContext';
import { JavaClassIcon, JavaInterfaceIcon, JavaRecordIcon, JavaEnumIcon, JavaAnnotationIcon } from '../icons/FileIcons';

export type JavaClassKind = 'class' | 'interface' | 'record' | 'enum' | 'annotation';

interface NewJavaClassModalProps {
  isOpen: boolean;
  targetDir: string;
  onClose: () => void;
  defaultKind?: JavaClassKind;
}

const KINDS: Array<{ kind: JavaClassKind; label: string; Icon: React.FC<{ className?: string }> }> = [
  { kind: 'class', label: 'Class', Icon: JavaClassIcon },
  { kind: 'interface', label: 'Interface', Icon: JavaInterfaceIcon },
  { kind: 'record', label: 'Record', Icon: JavaRecordIcon },
  { kind: 'enum', label: 'Enum', Icon: JavaEnumIcon },
  { kind: 'annotation', label: 'Annotation', Icon: JavaAnnotationIcon },
];

export const NewJavaClassModal: React.FC<NewJavaClassModalProps> = ({ isOpen, targetDir, onClose, defaultKind = 'class' }) => {
  const { refreshTree, openFile } = useIDE();
  const [name, setName] = useState('');
  const [idx, setIdx] = useState(0);
  const [pkg, setPkg] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setName(''); setErr(''); setBusy(false);
    setIdx(Math.max(0, KINDS.findIndex((k) => k.kind === defaultKind)));
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    let alive = true;
    fetch(`/api/java/detect-package?dir=${encodeURIComponent(targetDir)}`)
      .then((r) => r.json()).then((d) => alive && setPkg(d.success && d.package ? d.package : ''))
      .catch(() => alive && setPkg(''));
    return () => { alive = false; clearTimeout(t); };
  }, [isOpen, targetDir, defaultKind]);

  if (!isOpen) return null;

  const submit = async (i = idx) => {
    const n = name.trim();
    if (!n || busy) return;
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/java/create-class', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetDir, name: n, kind: KINDS[i].kind, customPackage: pkg }),
      });
      const d = await res.json();
      if (d.success && d.filePath) { await refreshTree(); await openFile(d.filePath, d.name || `${n}.java`); onClose(); }
      else setErr(d.error || 'Failed to create Java file');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const Current = KINDS[idx].Icon;
  return createPortal(
    <div className="fixed inset-0 z-[200] bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4 font-sans select-none" onMouseDown={onClose}>
      <div className="w-[340px] bg-jb-panel border border-jb-border rounded-lg shadow-2xl overflow-hidden text-jb-text select-none text-[13px]" onMouseDown={(e) => e.stopPropagation()}>
        <div className="h-8 flex items-center justify-center bg-jb-sidebar text-jb-textMuted border-b border-jb-border">New Java Class</div>
        <div className="flex items-center gap-2 px-3 py-2 border-b border-jb-border">
          <Current className="w-4 h-4 shrink-0" />
          <input
            ref={inputRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => (i + 1) % KINDS.length); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => (i - 1 + KINDS.length) % KINDS.length); }
              else if (e.key === 'Enter') { e.preventDefault(); void submit(); }
              else if (e.key === 'Escape') onClose();
            }}
            className="flex-1 bg-transparent outline-none text-white placeholder:text-jb-textDim"
          />
        </div>
        <div className="py-1">
          {KINDS.map(({ kind, label, Icon }, i) => (
            <div
              key={kind}
              onMouseEnter={() => setIdx(i)}
              onClick={() => { setIdx(i); if (name.trim()) void submit(i); else inputRef.current?.focus(); }}
              className={`flex items-center gap-2 px-3 py-1 cursor-pointer ${i === idx ? 'bg-jb-active text-white' : ''}`}
            >
              <Icon className="w-4 h-4" /><span>{label}</span>
            </div>
          ))}
        </div>
        {(err || pkg) && (
          <div className={`px-3 py-1.5 border-t border-jb-border text-[11.5px] font-mono truncate ${err ? 'text-jb-red' : 'text-jb-textDim'}`}>
            {err || `package ${pkg};`}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};