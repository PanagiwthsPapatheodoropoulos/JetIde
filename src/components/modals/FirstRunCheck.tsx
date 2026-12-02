import React, { useEffect, useState, useRef } from 'react';
import { trapFocus } from '../../utils/a11y';
import { postJson } from '../../utils/api';

interface ToolStatus {
  id: string;
  label: string;
  need: string;
  ok: boolean;
  version?: string;
}

export const FirstRunCheck: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const modalRef = useRef<HTMLDivElement>(null);

  const runCheck = (force = false) => {
    const checked = localStorage.getItem('jetide_first_run_checked');
    const sessionWarned = sessionStorage.getItem('jetide_git_warned_session');
    if (!force && checked === '1' && sessionWarned === '1') return;

    setLoading(true);
    if (force) setIsOpen(true);
    fetch('/api/env/check')
      .then((r) => r.json())
      .then((data) => {
        if (data.success && Array.isArray(data.tools)) {
          setTools(data.tools);
          const gitMissing = data.tools.some((t: ToolStatus) => t.id === 'git' && !t.ok);
          if (force) {
            setIsOpen(true);
          } else if (gitMissing && sessionWarned !== '1') {
            sessionStorage.setItem('jetide_git_warned_session', '1');
            setIsOpen(true);
          } else if (!checked) {
            setIsOpen(true);
          }
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    runCheck(false);
    const onEnvCheck = () => runCheck(true);
    window.addEventListener('jetide:env-check', onEnvCheck);
    return () => window.removeEventListener('jetide:env-check', onEnvCheck);
  }, []);

  useEffect(() => {
    if (!isOpen || !modalRef.current) return;
    return trapFocus(modalRef.current, () => handleDismiss());
  }, [isOpen]);

  const handleDismiss = () => {
    localStorage.setItem('jetide_first_run_checked', '1');
    sessionStorage.setItem('jetide_git_warned_session', '1');
    setIsOpen(false);
  };

  const locateTool = async (id: string) => {
    const settingKey = id === 'git' ? 'gitPath' : id === 'python' ? 'pythonPath' : id === 'java' ? 'javaPath' : '';
    if (!settingKey) return;
    try {
      const endpoint = id === 'java' ? '/api/fs/pick-folder' : '/api/fs/pick-file';
      const picked = await (await fetch(endpoint)).json();
      if (!picked?.path) return;
      try {
        const cur = JSON.parse(localStorage.getItem('jetide_settings') || '{}');
        cur[settingKey] = picked.path;
        localStorage.setItem('jetide_settings', JSON.stringify(cur));
        window.dispatchEvent(new Event('jetide:settings-changed'));
      } catch {}
      await postJson('/api/settings', { [settingKey]: picked.path });
      runCheck(true);
    } catch {}
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4">
      <div
        ref={modalRef}
        className="w-full max-w-lg bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-jb-text font-sans select-none"
      >
        <div className="px-6 py-4 border-b border-jb-border flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="text-jb-blue font-bold text-base">JetIDE</span>
            <span className="text-xs text-jb-textDim font-medium">Environment Health Check</span>
          </div>
          <button
            onClick={handleDismiss}
            className="text-jb-textDim hover:text-jb-text p-1 rounded transition-colors text-sm"
          >
            ✕
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
          <p className="text-xs text-jb-textDim">
            JetIDE detected the following compilers, runtimes, and tools installed on your machine:
          </p>

          <div className="space-y-2">
            {loading ? (
              <div className="text-xs text-jb-textDim py-4 text-center">Checking development environment...</div>
            ) : (
              tools.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between p-2.5 bg-jb-bg/50 border border-jb-border/60 rounded text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <span className={t.ok ? 'text-green-500 font-bold' : 'text-amber-500 font-bold'}>
                      {t.ok ? '✓' : '○'}
                    </span>
                    <div>
                      <div className="font-medium text-jb-text">{t.label}</div>
                      <div className="text-[11px] text-jb-textDim">{t.need}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-jb-textDim truncate max-w-[220px]">
                    {t.ok ? (
                      t.version || 'Detected'
                    ) : (
                      <>
                        <span className="text-amber-500/80">Not detected</span>
                        {(t.id === 'git' || t.id === 'python' || t.id === 'java') && (
                          <button
                            type="button"
                            onClick={() => void locateTool(t.id)}
                            className="px-2 py-0.5 font-sans text-[11px] jb-btn-secondary"
                          >
                            Locate…
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="px-6 py-3.5 bg-jb-bg/30 border-t border-jb-border flex items-center justify-between gap-2">
          <button
            onClick={() => runCheck(true)}
            disabled={loading}
            className="px-3 py-1.5 jb-btn-secondary text-xs disabled:opacity-50"
          >
            {loading ? 'Checking...' : 'Re-check'}
          </button>
          <button
            onClick={handleDismiss}
            className="px-4 py-1.5 bg-jb-blue hover:bg-blue-600 text-white rounded text-xs font-medium transition-colors"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
};
