import React from 'react';
import { EDITOR_SETTINGS, SettingDef } from '../../utils/editorSettings';

export interface EditorOptionsFormProps {
  settings: Record<string, any>;
  onChange: (key: string, value: any) => void;
}

export const EditorOptionsForm: React.FC<EditorOptionsFormProps> = ({ settings, onChange }) => {
  const categories = Array.from(new Set(EDITOR_SETTINGS.map((s) => s.category)));

  return (
    <div className="space-y-5">
      {categories.map((cat) => {
        const items = EDITOR_SETTINGS.filter((s) => s.category === cat);
        return (
          <div key={cat} className="space-y-3">
            <h4 className="text-[12px] font-semibold uppercase tracking-wider text-jb-textDim border-b border-jb-border/40 pb-1">
              {cat}
            </h4>
            <div className="space-y-2.5">
              {items.map((item) => {
                const val = settings[item.key] !== undefined ? settings[item.key] : item.default;

                if (item.type === 'boolean') {
                  return (
                    <label key={item.key} className="flex items-start gap-2.5 cursor-pointer text-jb-text hover:text-white text-[12.5px]">
                      <input
                        type="checkbox"
                        checked={Boolean(val)}
                        onChange={(e) => onChange(item.key, e.target.checked)}
                        className="mt-0.5 rounded border-jb-border bg-jb-bg text-jb-blue focus:ring-0"
                      />
                      <div>
                        <span className="font-medium">{item.label}</span>
                        {item.description && (
                          <p className="text-[11px] text-jb-textDim mt-0.5">{item.description}</p>
                        )}
                      </div>
                    </label>
                  );
                }

                if (item.type === 'select') {
                  return (
                    <div key={item.key} className="flex items-center justify-between gap-4">
                      <div>
                        <label className="text-[12.5px] text-jb-text font-medium">{item.label}</label>
                        {item.description && (
                          <p className="text-[11px] text-jb-textDim">{item.description}</p>
                        )}
                      </div>
                      <select
                        value={String(val)}
                        onChange={(e) => onChange(item.key, e.target.value)}
                        className="bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-[12px] text-white outline-none focus:border-jb-blue"
                      >
                        {item.options?.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                }

                if (item.type === 'number') {
                  return (
                    <div key={item.key} className="flex items-center justify-between gap-4">
                      <div>
                        <label className="text-[12.5px] text-jb-text font-medium">{item.label}</label>
                        {item.description && (
                          <p className="text-[11px] text-jb-textDim">{item.description}</p>
                        )}
                      </div>
                      <input
                        type="number"
                        min={item.min}
                        max={item.max}
                        step={item.step || 1}
                        value={val}
                        onChange={(e) => onChange(item.key, Number(e.target.value))}
                        className="w-24 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-[12px] text-white outline-none focus:border-jb-blue"
                      />
                    </div>
                  );
                }

                return (
                  <div key={item.key} className="space-y-1">
                    <label className="block text-[12.5px] text-jb-text font-medium">{item.label}</label>
                    {item.description && (
                      <p className="text-[11px] text-jb-textDim">{item.description}</p>
                    )}
                    <input
                      type="text"
                      value={String(val ?? '')}
                      onChange={(e) => onChange(item.key, e.target.value)}
                      className="w-full bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-[12px] text-white font-mono outline-none focus:border-jb-blue"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};
