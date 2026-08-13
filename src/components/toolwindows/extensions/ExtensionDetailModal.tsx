import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Star, X, Trash2, Check, ExternalLink } from 'lucide-react';
import { selectTheme, useThemeState } from '../../../theme/themeManager';
import { setIconTheme, useIconTheme } from '../../../utils/iconTheme';
import { reactivateExtensionHost } from '../../../utils/extHostClient';
import { confirmDialog } from '../../../utils/dialogs';
import { postJson } from '../../../utils/api';
import { Ext, Icon, Markdown, fmt, openLink } from './ExtensionMarkdown';

export const ExtensionDetail: React.FC<{ ext: Ext; inst?: Ext; busy: boolean; onAct: (k: 'install' | 'uninstall') => void; onClose: () => void }> = ({ ext, inst, busy, onAct, onClose }) => {
  const [d, setD] = useState<any>(null);
  const [tab, setTab] = useState<'details' | 'features'>('details');
  const [code, setCode] = useState<{ hasMain: boolean; trusted: boolean; allowSpawn: boolean; unrestricted: boolean; running: boolean } | null>(null);
  const iconTheme = useIconTheme();
  const { current } = useThemeState();

  const loadCode = useCallback(async () => {
    if (!inst) { setCode(null); return; }
    try {
      const res = await postJson<{ success: boolean; hasMain: boolean; trusted: boolean; allowSpawn: boolean; unrestricted: boolean; running: boolean }>('/api/ext/host/info', { id: inst.id });
      if (res.success) setCode(res);
    } catch {}
  }, [inst]);

  useEffect(() => {
    void loadCode();
  }, [loadCode]);

  const setTrust = async (patch: { allowSpawn?: boolean; unrestricted?: boolean }) => {
    if (!inst) return;
    try {
      await postJson('/api/ext/host/trust', { id: inst.id, ...patch });
      await loadCode();
      await reactivateExtensionHost();
    } catch (e: any) {
      alert(`Could not update extension trust: ${e?.message || e}`);
    }
  };

  const toggleUnrestricted = async () => {
    if (!code) return;
    if (!code.unrestricted) {
      const ok = await confirmDialog({
        title: 'Allow unrestricted file access?',
        message: `"${ext.displayName}" will be able to read and write any file your user account can (SSH keys, browser profiles, other projects).`,
        okText: 'Allow', danger: true,
      });
      if (!ok) return;
    }
    await setTrust({ unrestricted: !code.unrestricted });
  };

  const toggleSpawn = async () => {
    if (!code) return;
    if (!code.allowSpawn) {
      const ok = await confirmDialog({
        title: 'Allow starting programs?',
        message: `"${ext.displayName}" will be allowed to start external processes and scripts.`,
        okText: 'Allow', danger: true,
      });
      if (!ok) return;
    }
    await setTrust({ allowSpawn: !code.allowSpawn });
  };

  const approve = async () => {
    if (!inst) return;
    const ok = await confirmDialog({
      title: 'Run extension code?',
      message: `"${ext.displayName}" wants to run JavaScript with your user permissions.\n\nOnly continue if you trust this extension.`,
      okText: 'Trust & Run', danger: true,
    });
    if (!ok) return;
    await setTrust({ allowSpawn: false, unrestricted: false });
  };

  const revokeTrust = async () => {
    if (!inst) return;
    const ok = await confirmDialog({
      title: 'Revoke Extension Trust',
      message: `Stop extension "${inst.displayName}" and revoke execution trust?`,
      okText: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    try {
      await postJson('/api/ext/host/trust', { id: inst.id, revoke: true });
      await loadCode();
      await reactivateExtensionHost();
    } catch (e: any) {
      alert(`Could not revoke trust: ${e?.message || e}`);
    }
  };

  useEffect(() => {
    let alive = true;
    fetch(`/api/ext/detail?ns=${encodeURIComponent(ext.namespace)}&name=${encodeURIComponent(ext.name)}`)
      .then((r) => r.json()).then((x) => alive && setD(x.success ? x.ext : null)).catch(() => {});
    return () => { alive = false; };
  }, [ext.namespace, ext.name]);

  const c = d?.contributes || {};
  const features: Array<[string, number, boolean]> = [
    ['Color themes', c.themes || 0, true], ['File icon themes', c.iconThemes || 0, true], ['Snippets', c.snippets || 0, true],
    ['Languages / grammars', (c.languages || 0) + (c.grammars || 0), false],
    ['Commands (extension host, basic API)', c.commands || 0, true],
    ['Keybindings', c.keybindings || 0, false], ['Debuggers', c.debuggers || 0, false],
  ];

  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
      <div className="w-full max-w-5xl h-[86vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b border-jb-border bg-jb-sidebar flex gap-4">
          <Icon src={d?.icon || ext.icon} size={84} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-3">
              <h2 className="text-[20px] font-semibold text-white truncate">{ext.displayName}</h2>
              <span className="text-[12px] text-jb-textDim">v{d?.version || ext.version}</span>
            </div>
            <div className="text-[12px] text-jb-textMuted mt-0.5">{ext.namespace}{d?.license ? ` · ${d.license}` : ''}</div>
            <div className="flex items-center gap-4 text-[12px] text-jb-textMuted mt-1">
              <span className="flex items-center gap-1"><Download className="w-3 h-3" />{fmt(d?.downloads ?? ext.downloads)}</span>
              {(d?.rating ?? ext.rating) ? <span className="flex items-center gap-1"><Star className="w-3 h-3 text-jb-amber fill-jb-amber" />{(d?.rating ?? ext.rating).toFixed(1)} ({d?.reviews ?? 0})</span> : null}
              {d?.repository && <button onClick={() => openLink(d.repository)} className="flex items-center gap-1 text-jb-blue hover:underline"><ExternalLink className="w-3 h-3" />Repository</button>}
            </div>
            <p className="text-[13px] text-jb-text mt-2">{ext.description}</p>
            <div className="flex flex-wrap items-center gap-2 mt-3">
              {inst ? (
                <button disabled={busy} onClick={() => onAct('uninstall')} className="px-3 py-1 rounded bg-jb-hover hover:bg-jb-border text-white text-[12px] flex items-center gap-1.5 disabled:opacity-50"><Trash2 className="w-3.5 h-3.5" />{busy ? 'Working…' : 'Uninstall'}</button>
              ) : (
                <button disabled={busy} onClick={() => onAct('install')} className="px-4 py-1 rounded bg-jb-blue hover:bg-blue-600 text-white text-[12px] font-medium disabled:opacity-50">{busy ? 'Installing…' : 'Install'}</button>
              )}
              {inst?.themes?.map((t) => (
                <button key={t.id} onClick={() => selectTheme(t.id)} className={`px-2.5 py-1 rounded border text-[11.5px] flex items-center gap-1 ${current.id === t.id ? 'border-jb-green text-jb-green' : 'border-jb-border text-jb-text hover:bg-jb-hover'}`}>
                  {current.id === t.id && <Check className="w-3 h-3" />}Color theme: {t.name}
                </button>
              ))}
              {inst?.iconThemes?.map((t) => {
                const id = `${inst.id}::${t.id}`;
                const on = iconTheme?.id === id;
                return (
                  <button key={id} onClick={() => setIconTheme(on ? null : id)} className={`px-2.5 py-1 rounded border text-[11.5px] flex items-center gap-1 ${on ? 'border-jb-green text-jb-green' : 'border-jb-border text-jb-text hover:bg-jb-hover'}`}>
                    {on && <Check className="w-3 h-3" />}File icons: {t.label}
                  </button>
                );
              })}
            </div>
          </div>
          <button onClick={onClose} className="self-start p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        <div className="flex border-b border-jb-border px-4 text-[12px]">
          {(['details', 'features'] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`px-3 py-2 capitalize relative ${tab === t ? 'text-white' : 'text-jb-textMuted hover:text-white'}`}>
              {t}{tab === t && <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-jb-blue" />}
            </button>
          ))}
        </div>
        {inst && code?.hasMain && (
          <div className="px-5 py-3 border-b border-jb-border bg-jb-bg/60 space-y-2 text-[12px]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${code.running ? 'bg-jb-green animate-pulse' : code.trusted ? 'bg-jb-green' : 'bg-jb-amber'}`} />
                <span className="text-white font-medium">Extension Code:</span>
                <span className={code.trusted ? 'text-jb-green' : 'text-jb-amber'}>
                  {code.trusted
                    ? (code.running ? 'Approved and running in isolated process' : 'Approved')
                    : 'Requires approval to run JavaScript code'}
                </span>
              </div>
              <div>
                {code.trusted ? (
                  <button
                    onClick={() => void revokeTrust()}
                    className="px-2.5 py-0.5 rounded bg-jb-red/15 text-jb-red border border-jb-red/30 hover:bg-jb-red/25 transition-colors text-[11px]"
                  >
                    Revoke Trust
                  </button>
                ) : (
                  <button
                    onClick={() => void approve()}
                    className="px-3 py-1 rounded bg-jb-green text-black font-semibold hover:bg-green-500 transition-colors text-[11px]"
                  >
                    Approve and Run
                  </button>
                )}
              </div>
            </div>
            {code.trusted && (
              <div className="space-y-1.5 pt-1.5 border-t border-jb-border/40 text-[11.5px]">
                <label className="flex items-center gap-2 cursor-pointer text-jb-text hover:text-white">
                  <input
                    type="checkbox"
                    className="accent-jb-blue"
                    checked={code.allowSpawn}
                    onChange={() => void toggleSpawn()}
                  />
                  <span>Allow starting programs (language servers, scripts). Dangerous: off by default.</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-jb-text hover:text-white">
                  <input
                    type="checkbox"
                    className="accent-jb-blue"
                    checked={code.unrestricted}
                    onChange={() => void toggleUnrestricted()}
                  />
                  <span>Unrestricted file access (turns the Node file sandbox off for this extension). Needed by Cline &amp; similar.</span>
                </label>
              </div>
            )}
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-6 select-text">
          {!d && <div className="text-jb-textDim animate-pulse">Loading…</div>}
          {d && tab === 'details' && (d.readme ? <Markdown text={d.readme} base={d.readmeBase} /> : <div className="text-jb-textDim">No README provided.</div>)}
          {d && tab === 'features' && (
            <div className="max-w-xl space-y-1.5 text-[13px]">
              {features.filter((f) => f[1] > 0).map(([label, count, ok]) => (
                <div key={label} className="flex items-center gap-2">
                  <span className={`w-4 text-center ${ok ? 'text-jb-green' : 'text-jb-amber'}`}>{ok ? '✓' : '–'}</span>
                  <span className="flex-1">{label}</span><span className="text-jb-textDim">{count}</span>
                  <span className={`text-[11px] ${ok ? 'text-jb-green' : 'text-jb-amber'}`}>{ok ? 'supported' : 'not supported in JetIDE'}</span>
                </div>
              ))}
              {features.every((f) => f[1] === 0) && <div className="text-jb-textDim">This extension contributes nothing JetIDE can read.</div>}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
