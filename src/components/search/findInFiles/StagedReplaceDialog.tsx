import React from 'react';
import { StagedReplaceFile } from './LineRenderers';

interface StagedReplaceDialogProps {
  query: string;
  replacement: string;
  staged: StagedReplaceFile[];
  setStaged: React.Dispatch<React.SetStateAction<StagedReplaceFile[] | null>>;
  onConfirmReplace: () => Promise<void>;
}

export const StagedReplaceDialog: React.FC<StagedReplaceDialogProps> = ({
  query,
  replacement,
  staged,
  setStaged,
  onConfirmReplace,
}) => (
  <div className="fixed inset-0 z-[210] bg-black/60 flex items-center justify-center p-6" onClick={() => setStaged(null)}>
    <div className="w-[760px] max-w-full max-h-[80vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-[12px]" onClick={(e) => e.stopPropagation()}>
      <div className="px-4 py-2.5 border-b border-jb-border bg-jb-sidebar flex items-center gap-3">
        <span className="font-semibold text-white truncate">Replace “{query}” → “{replacement}”</span>
        <span className="text-jb-textDim shrink-0">{staged.filter((f) => f.on).length} of {staged.length} files</span>
        <button className="ml-auto text-jb-blue hover:underline" onClick={() => setStaged(staged.map((f) => ({ ...f, on: true })))}>All</button>
        <button className="text-jb-blue hover:underline" onClick={() => setStaged(staged.map((f) => ({ ...f, on: false })))}>None</button>
      </div>
      <div className="flex-1 overflow-y-auto divide-y divide-jb-border/40">
        {staged.map((f, i) => (
          <div key={f.filePath} className="px-4 py-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="accent-jb-blue" checked={f.on} onChange={() => setStaged(staged.map((x, j) => (j === i ? { ...x, on: !x.on } : x)))} />
              <span className="text-white truncate">{f.relPath}</span>
              <span className="text-jb-textDim shrink-0">{f.count} line{f.count === 1 ? '' : 's'}</span>
            </label>
            {f.samples.map((s) => (
              <div key={s.line} className="ml-6 mt-1 font-mono text-[11.5px] leading-5">
                <div className="truncate text-jb-red/90">- {s.line}: {s.before.trim()}</div>
                <div className="truncate text-jb-green">+ {s.line}: {s.after.trim()}</div>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="px-4 py-2.5 border-t border-jb-border bg-jb-sidebar flex justify-end gap-2">
        <button className="px-3 py-1.5 rounded hover:bg-jb-hover" onClick={() => setStaged(null)}>Cancel</button>
        <button disabled={!staged.some((f) => f.on)} className="px-4 py-1.5 rounded bg-jb-blue text-white font-medium disabled:opacity-40" onClick={() => void onConfirmReplace()}>
          Replace in {staged.filter((f) => f.on).length} file(s)
        </button>
      </div>
    </div>
  </div>
);
