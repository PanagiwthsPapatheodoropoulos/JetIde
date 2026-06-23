import React, { useEffect, useRef, useState } from 'react';
import { Folder, FolderOpen, ChevronUp, X } from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { dirname } from '../../utils/paths';
import { useIDE } from '../../context/IDEContext';
import { moveNode, canDropOn } from '../toolwindows/project/fileActions';

export interface MoveRequest { path: string; name: string; isDir: boolean; destDir?: string }
interface Browse { path: string; parent: string | null; entries: Array<{ name: string; path: string }> }

export const MoveRefactorModal: React.FC<{ request: MoveRequest | null; onClose: () => void }> = ({ request, onClose }) => {
  const { workspacePath } = useIDE();
  const [target, setTarget] = useState('');
  const [updateImports, setUpdateImports] = useState(true);
  const [updatePackages, setUpdatePackages] = useState(true);
  const [busy, setBusy] = useState(false);
  const [browse, setBrowse] = useState<Browse | null>(null);
  const [showBrowse, setShowBrowse] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadBrowse = (p: string) =>
    fetch(`/api/fs/browse?path=${encodeURIComponent(p)}`).then((r) => r.json())
      .then((d) => { if (d.success) setBrowse(d); }).catch(() => {});

  useEffect(() => {
    if (!request) return;
    setTarget(request.destDir ?? dirname(request.path));
    setBusy(false);
    setShowBrowse(false);
    setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 30);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [request, busy, onClose]);

  if (!request) return null;

  const src = { path: request.path, name: request.name, isDir: request.isDir };
  const dir = target.trim();
  const error = !dir ? 'Choose a target directory'
    : !canDropOn(src, dir) ? (request.isDir ? 'Cannot move into this folder (same location or inside itself)' : 'The file is already in this directory')
    : '';
  const javaRelevant = request.isDir || /\.java$/i.test(request.name);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (error || busy) return;
    setBusy(true);
    const ok = await moveNode(request.path, request.name, dir, { updateImports, updatePackages });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[400] font-sans" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form onSubmit={submit} className="w-[520px] max-w-[92vw] bg-jb-panel border border-jb-border rounded-lg shadow-2xl text-jb-text text-[12.5px]">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-jb-border bg-jb-sidebar rounded-t-lg">
          <div className="flex items-center gap-2 min-w-0">
            {request.isDir ? <Folder className="w-4 h-4 text-jb-blue shrink-0" /> : <span className="shrink-0">{getFileIcon(request.name)}</span>}
            <span className="font-semibold text-white truncate">Move {request.isDir ? 'directory' : 'file'} '{request.name}'</span>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-4 space-y-3">
          <div className="text-[11px] text-jb-textDim truncate" title={request.path}>From: {request.path}</div>

          <label className="block">
            <span className="text-jb-textDim">To directory:</span>
            <div className="flex gap-1.5 mt-1">
              <input
                ref={inputRef}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                spellCheck={false}
                className="flex-1 min-w-0 px-2.5 py-1.5 bg-jb-bg border border-jb-border rounded text-white outline-none focus:border-jb-blue font-mono text-[12px]"
              />
              <button type="button" title="Browse…"
                onClick={() => { const next = !showBrowse; setShowBrowse(next); if (next) void loadBrowse(dir || workspacePath); }}
                className="px-2 rounded border border-jb-border hover:bg-jb-hover"><FolderOpen className="w-4 h-4" /></button>
              <button type="button" onClick={() => setTarget(workspacePath)} className="px-2 rounded border border-jb-border hover:bg-jb-hover text-[11px]">Root</button>
            </div>
          </label>

          {showBrowse && browse && (
            <div className="border border-jb-border rounded bg-jb-bg max-h-44 overflow-y-auto">
              <div className="flex items-center gap-1 px-2 py-1 border-b border-jb-border/60 text-[11px] text-jb-textDim sticky top-0 bg-jb-bg">
                <button type="button" disabled={!browse.parent} onClick={() => browse.parent && void loadBrowse(browse.parent)}
                  className="p-0.5 rounded hover:bg-jb-hover disabled:opacity-30"><ChevronUp className="w-3.5 h-3.5" /></button>
                <span className="truncate font-mono">{browse.path}</span>
                <button type="button" onClick={() => setTarget(browse.path)} className="ml-auto px-1.5 rounded bg-jb-blue/20 text-jb-blue shrink-0">Select</button>
              </div>
              {browse.entries.map((en) => (
                <div key={en.path} onClick={() => { setTarget(en.path); void loadBrowse(en.path); }}
                  className="px-3 py-1 cursor-pointer hover:bg-jb-hover flex items-center gap-1.5 truncate">
                  <Folder className="w-3.5 h-3.5 text-jb-textDim shrink-0" /><span className="truncate">{en.name}</span>
                </div>
              ))}
              {!browse.entries.length && <div className="px-3 py-2 text-jb-textDim italic">No sub-folders</div>}
            </div>
          )}

          <div className="space-y-1.5 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="accent-jb-blue" checked={updateImports} onChange={(e) => setUpdateImports(e.target.checked)} />
              Search for references and update imports
            </label>
            {javaRelevant && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" className="accent-jb-blue" checked={updatePackages} onChange={(e) => setUpdatePackages(e.target.checked)} />
                Update package declarations (Java)
              </label>
            )}
          </div>

          {error && target.trim() !== '' && <div className="text-[11.5px] text-amber-400">{error}</div>}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t border-jb-border text-[12px]">
          <button type="button" onClick={onClose} disabled={busy} className="px-3 py-1 rounded text-jb-textDim hover:bg-jb-hover">Cancel (Esc)</button>
          <button type="submit" disabled={!!error || busy} className="px-4 py-1 rounded bg-jb-blue hover:bg-blue-600 text-white font-medium disabled:opacity-40">
            {busy ? 'Refactoring…' : 'Refactor'}
          </button>
        </div>
      </form>
    </div>
  );
};
