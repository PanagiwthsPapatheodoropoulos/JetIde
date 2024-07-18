import React, { useEffect, useRef, useState } from 'react';
import { useIDE } from '../../context/IDEContext';

const ENCODINGS: Array<[string, string]> = [
  ['utf8', 'UTF-8'], ['utf16le', 'UTF-16 LE'], ['utf16be', 'UTF-16 BE'],
  ['windows-1252', 'Windows-1252 (Western)'], ['iso-8859-1', 'ISO-8859-1'], ['windows-1251', 'Windows-1251 (Cyrillic)'],
  ['koi8-r', 'KOI8-R'], ['gbk', 'GBK (Chinese)'], ['big5', 'Big5'], ['shift_jis', 'Shift_JIS'], ['euc-kr', 'EUC-KR'],
];
const label = (e = 'utf8', bom = false) => `${ENCODINGS.find((x) => x[0] === e)?.[1] ?? e.toUpperCase()}${bom && e === 'utf8' ? ' BOM' : ''}`;

export const EncodingSwitcher: React.FC = () => {
  const { activeTab, setTabEncoding } = useIDE();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'reload' | 'convert'>('reload');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open]);
  if (!activeTab) return null;
  const locked = !!(activeTab.isReadOnly || activeTab.isImage);

  return (
    <div className="relative" ref={ref}>
      <span onClick={() => !locked && setOpen((o) => !o)} className={locked ? '' : 'hover:text-white cursor-pointer'} title="File encoding">
        {label(activeTab.encoding, activeTab.bom)}
      </span>
      {open && (
        <div className="absolute bottom-6 right-0 w-56 max-h-72 overflow-y-auto bg-jb-menu border border-jb-border/80 shadow-2xl rounded py-1 z-[300] text-[12px]">
          <div className="flex gap-1 px-2 pb-1 border-b border-jb-border/60">
            {(['reload', 'convert'] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)} className={`px-2 py-0.5 rounded ${mode === m ? 'bg-jb-active text-white' : 'text-jb-textMuted hover:text-white'}`}>
                {m === 'reload' ? 'Reload as' : 'Convert to'}
              </button>
            ))}
          </div>
          {ENCODINGS.map(([id, name]) => (
            <button
              key={id}
              onClick={() => { setOpen(false); void setTabEncoding(activeTab.id, id, mode); }}
              className={`w-full px-3 py-1 text-left hover:bg-jb-selection hover:text-white ${id === (activeTab.encoding || 'utf8') ? 'text-jb-blue font-medium' : 'text-jb-text'}`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
