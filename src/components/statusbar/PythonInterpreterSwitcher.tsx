import React, { useEffect, useRef, useState } from 'react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { alertDialog } from '../../utils/dialogs';

interface Interp { path: string; version: string; venv: boolean; kind: string }

export const PythonInterpreterSwitcher: React.FC = () => {
  const { workspacePath } = useIDE();
  const [cur, setCur] = useState<Interp | null>(null);
  const [list, setList] = useState<Interp[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  const loadCurrent = () => {
    if (!workspacePath) return;
    fetch(`/api/dev/python/current?path=${encodeURIComponent(workspacePath)}`).then((r) => r.json()).then((d) => setCur(d.success ? d.current : null)).catch(() => {});
  };
  useEffect(loadCurrent, [workspacePath]);
  useEffect(() => {
    if (!open) return;
    setList(null); setErr('');
    fetch(`/api/dev/python/interpreters?path=${encodeURIComponent(workspacePath)}`).then((r) => r.json())
      .then((d) => { if (d.success) { setList(d.interpreters); setSelected(d.selected); } else setErr(d.error || 'Failed'); }).catch((e) => setErr(e.message));
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open, workspacePath]);

  const choose = async (path: string) => {
    setOpen(false);
    try { await postJson('/api/dev/python/select', { workspace: workspacePath, path }); } catch (e: any) { await alertDialog({ title: 'Python Interpreter', message: e.message, icon: 'warning' }); }
    loadCurrent();
    window.dispatchEvent(new CustomEvent('lsp-status-update'));
  };

  return (
    <div className="relative" ref={ref}>
      <span onClick={() => setOpen((o) => !o)} className="hover:text-white cursor-pointer" title={cur?.path || 'Select Python interpreter'}>
        {cur ? `Python ${cur.version}${cur.venv ? ' (venv)' : ''}` : 'No interpreter'}
      </span>
      {open && (
        <div className="absolute bottom-6 right-0 w-96 max-h-72 overflow-y-auto bg-jb-menu border border-jb-border/80 shadow-2xl rounded py-1 z-[300] text-[12px]">
          <div className="px-3 py-1 font-semibold text-white border-b border-jb-border/60">Python Interpreter</div>
          {err && <div className="px-3 py-2 text-jb-red">{err}</div>}
          {!list && !err && <div className="px-3 py-2 text-jb-textDim animate-pulse">Scanning interpreters…</div>}
          {selected && <button onClick={() => choose('')} className="w-full px-3 py-1 text-left text-jb-textDim hover:bg-jb-selection hover:text-white">↺ Use auto-detected interpreter</button>}
          {list?.map((i) => (
            <button key={i.path} onClick={() => choose(i.path)} className={`w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white ${i.path === (selected || cur?.path) ? 'text-jb-blue' : 'text-jb-text'}`}>
              <div className="flex justify-between"><span>Python {i.version}{i.venv ? ' (venv)' : ''}</span><span className="text-[10.5px] text-jb-textDim">{i.kind}</span></div>
              <div className="text-[10.5px] text-jb-textDim truncate font-mono">{i.path}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};