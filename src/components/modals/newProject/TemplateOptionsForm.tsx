import React from 'react';
import { Layers } from 'lucide-react';

export interface TemplateOptionChoice {
  value: string;
  label: string;
}

export interface TemplateOption {
  id: string;
  label: string;
  type: 'select' | 'text' | 'checkbox';
  default: string | boolean;
  options?: TemplateOptionChoice[];
  description?: string;
}

export interface TemplateItem {
  id: string;
  name: string;
  language: string;
  category: string;
  description: string;
  icon: string;
  entryFile: string;
  remote?: string;
  optionsSchema?: TemplateOption[];
}

interface TemplateOptionsFormProps {
  selectedTemplate: TemplateItem;
  projectName: string;
  templateOptions: Record<string, any>;
  onChangeOption: (id: string, value: any) => void;
}

export const TemplateOptionsForm: React.FC<TemplateOptionsFormProps> = ({
  selectedTemplate,
  projectName,
  templateOptions,
  onChangeOption,
}) => {
  if (!selectedTemplate.optionsSchema || selectedTemplate.optionsSchema.length === 0) return null;

  return (
    <div className="p-3.5 rounded-lg border border-jb-border/70 bg-jb-bg/40 space-y-3 animate-fade-in">
      <div className="flex items-center justify-between border-b border-jb-border/60 pb-2">
        <div className="flex items-center gap-2">
          <Layers className="w-3.5 h-3.5 text-jb-blue" />
          <span className="text-[12.5px] font-semibold text-white">
            {selectedTemplate.name} Configuration
          </span>
        </div>
        <span className="text-[10px] font-mono text-jb-blue px-1.5 py-0.5 rounded bg-jb-blue/15 border border-jb-blue/30 font-medium">
          {selectedTemplate.language.toUpperCase()}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        {selectedTemplate.optionsSchema.map((opt) => {
          if (opt.type === 'select') {
            return (
              <label key={opt.id} className="space-y-1 text-[11.5px] text-jb-textDim block">
                <span className="font-medium text-jb-text">{opt.label}</span>
                <select
                  value={templateOptions[opt.id] ?? opt.default}
                  onChange={(e) => onChangeOption(opt.id, e.target.value)}
                  className="w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-[12px] text-white focus:outline-none focus:border-jb-blue"
                >
                  {opt.options?.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                {opt.description && <div className="text-[10px] text-jb-textDim/80">{opt.description}</div>}
              </label>
            );
          }
          if (opt.type === 'text') {
            const raw = templateOptions[opt.id] !== undefined ? templateOptions[opt.id] : opt.default;
            const val = typeof raw === 'string' && raw.includes('${projectName}') ? raw.replace('${projectName}', projectName) : raw;
            return (
              <label key={opt.id} className="space-y-1 text-[11.5px] text-jb-textDim block">
                <span className="font-medium text-jb-text">{opt.label}</span>
                <input
                  type="text"
                  value={val}
                  onChange={(e) => onChangeOption(opt.id, e.target.value)}
                  className="w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-[12px] text-white focus:outline-none focus:border-jb-blue font-mono"
                />
                {opt.description && <div className="text-[10px] text-jb-textDim/80">{opt.description}</div>}
              </label>
            );
          }
          if (opt.type === 'checkbox') {
            const checked = templateOptions[opt.id] !== undefined ? !!templateOptions[opt.id] : !!opt.default;
            return (
              <label key={opt.id} className="col-span-2 flex items-center gap-2 cursor-pointer text-[12px] text-jb-text hover:text-white pt-1">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => onChangeOption(opt.id, e.target.checked)}
                  className="rounded border-jb-border bg-jb-bg text-jb-blue focus:ring-0"
                />
                <span>{opt.label}</span>
                {opt.description && <span className="text-[10px] text-jb-textDim/80 ml-1">({opt.description})</span>}
              </label>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
};
