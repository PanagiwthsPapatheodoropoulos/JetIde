import React from 'react';
import { setIconTheme, useIconTheme, useIconThemesList } from '../../utils/iconTheme';

export const IconThemePicker: React.FC = () => {
  const current = useIconTheme();
  const themes = useIconThemesList();      // live: install / uninstall / VSIX drop updates it without a reload
  return (
    <div className="flex items-center gap-3 text-[12px]">
      <label className="text-jb-textDim uppercase text-[11px] font-semibold w-32">File icon theme</label>
      <select
        value={current?.id ?? ''}
        onChange={(e) => void setIconTheme(e.target.value || null)}
        className="flex-1 bg-jb-bg border border-jb-border rounded px-2 py-1.5 text-white outline-none focus:border-jb-blue"
      >
        <option value="">JetIDE (built-in)</option>
        {themes.map((t) => <option key={t.id} value={t.id}>{t.label} — {t.ext}</option>)}
      </select>
    </div>
  );
};
