import React from 'react';
import { ExternalLink } from 'lucide-react';
import { AiClientConfig, Preset, PRESETS } from './typesAndPresets';

interface AiSettingsPanelProps {
  cfg: AiClientConfig;
  setCfg: React.Dispatch<React.SetStateAction<AiClientConfig>>;
  activePreset?: Preset;
  inline: boolean;
  setInline: (v: boolean) => void;
  onApplyPreset: (p: Preset) => void;
  onSave: () => void;
  onClearKey?: () => void;
}

export const AiSettingsPanel: React.FC<AiSettingsPanelProps> = ({
  cfg,
  setCfg,
  activePreset,
  inline,
  setInline,
  onApplyPreset,
  onSave,
  onClearKey,
}) => (
  <div className="p-3 border-b border-jb-border/70 space-y-2 text-[12px] bg-jb-panel shrink-0 max-h-[300px] overflow-y-auto">
    <div className="flex flex-wrap items-center gap-1.5 pb-1">
      <span className="text-[11px] text-jb-textDim font-medium mr-1">Presets:</span>
      {PRESETS.map((p) => {
        const isSel = activePreset?.id === p.id;
        const hasEnvKey = cfg.foundKeys?.[p.id];
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => onApplyPreset(p)}
            className={`px-2 py-0.5 rounded text-[11px] flex items-center gap-1 border transition-colors ${
              isSel
                ? 'bg-jb-blue text-white border-jb-blue shadow-sm font-medium'
                : 'bg-jb-bg border-jb-border hover:bg-jb-hover text-jb-text'
            }`}
          >
            <span>{p.name}</span>
            {hasEnvKey ? (
              <span
                className={`text-[9.5px] px-1 rounded font-normal ${
                  isSel
                    ? 'bg-white/20 text-white'
                    : 'bg-emerald-950/80 text-emerald-300 border border-emerald-700/50'
                }`}
              >
                ✓ .env
              </span>
            ) : p.tag ? (
              <span
                className={`text-[9.5px] px-1 py-0.2 rounded font-normal ${
                  isSel
                    ? 'bg-white/20 text-white'
                    : 'bg-emerald-950/60 text-emerald-400 border border-emerald-800/40'
                }`}
              >
                {p.tag}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>

    <div className="grid grid-cols-1 gap-2">
      <label className="flex flex-col gap-0.5 text-jb-textDim">
        Base URL (OpenAI-compatible endpoint)
        <input
          value={cfg.baseUrl}
          onChange={(e) => setCfg({ ...cfg, baseUrl: e.target.value })}
          placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
          className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none placeholder:text-jb-textDim/50"
        />
      </label>

      <label className="flex flex-col gap-0.5 text-jb-textDim">
        Model
        <input
          value={cfg.model}
          onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
          className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none"
        />
      </label>

      <label className="flex flex-col gap-0.5 text-jb-textDim">
        <span className="flex items-center justify-between">
          <span>
            API Key {cfg.keySource ? `(${cfg.keySource})` : cfg.hasKey ? '(saved)' : ''}
          </span>
          {activePreset?.keyUrl && (
            <a
              href={activePreset.keyUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[10.5px] text-jb-blue hover:underline inline-flex items-center gap-0.5"
            >
              <span>Get Key</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          )}
        </span>
        <input
          type="password"
          value={cfg.apiKey}
          onChange={(e) => setCfg({ ...cfg, apiKey: e.target.value })}
          placeholder={
            cfg.keySource
              ? `Active via ${cfg.keySource}`
              : 'Paste API key or add to .env...'
          }
          className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none placeholder:text-jb-textDim/50"
        />
      </label>
    </div>

    <div className="flex items-center justify-between pt-1 border-t border-jb-border/40">
      <label className="flex items-center gap-2 text-jb-text cursor-pointer text-[11px]">
        <input
          type="checkbox"
          className="accent-jb-blue"
          checked={inline}
          onChange={(e) => setInline(e.target.checked)}
        />
        Inline code completion while typing
      </label>
      <div className="flex items-center gap-1.5">
        {cfg.hasKey && onClearKey && (
          <button
            type="button"
            onClick={onClearKey}
            className="px-2 py-1 rounded border border-jb-border bg-jb-bg text-jb-textMuted hover:text-white hover:bg-jb-hover"
            title="Remove saved API key from ~/.jetide/ai.json"
          >
            Clear Key
          </button>
        )}
        <button
          onClick={onSave}
          className="px-3 py-1 rounded bg-jb-blue text-white font-medium hover:bg-jb-blue/90"
        >
          Save
        </button>
      </div>
    </div>
  </div>
);
