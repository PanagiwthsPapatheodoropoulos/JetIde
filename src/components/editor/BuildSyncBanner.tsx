import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { tabStore, useDebouncedTabContent } from '../../store/tabStore';
import { postJson } from '../../utils/api';

const KINDS: Array<{ re: RegExp; label: string; action: string }> = [
  { re: /^pom\.xml$/i, label: 'Maven build script changed', action: 'Load Maven Changes' },
  { re: /^(build|settings)\.gradle(\.kts)?$/i, label: 'Gradle build script changed', action: 'Load Gradle Changes' },
  { re: /^package\.json$/i, label: 'package.json changed', action: 'Run install' },
];

/** IntelliJ-style floating "Load Maven Changes" / "Run install" button, shown while a build file differs from what was last loaded. */
export const BuildSyncBanner: React.FC = () => {
  const { activeTab, workspacePath, saveFile, executeRun, notify } = useIDE();
  const kind = activeTab && !activeTab.isReadOnly ? KINDS.find((k) => k.re.test(activeTab.name)) : undefined;
  useDebouncedTabContent(kind ? activeTab!.id : null, 600);          // only a re-render trigger; the text is read from the store below
  const baseline = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState('');

  useEffect(() => {
    if (kind && activeTab && !baseline.current.has(activeTab.path)) baseline.current.set(activeTab.path, tabStore.getContent(activeTab.id));
  }, [kind, activeTab?.id, activeTab?.path]);

  const current = kind && activeTab ? tabStore.getContent(activeTab.id) : '';
  const base = activeTab ? baseline.current.get(activeTab.path) : undefined;
  if (!kind || !activeTab || base === undefined || current === base || hidden === current) return null;

  const apply = async () => {
    setBusy(true);
    try {
      await saveFile(activeTab.id);                                   // the backend / package manager reads the file from disk
      const res = await postJson<any>('/api/dev/build/reload', { workspace: workspacePath, file: activeTab.path });
      if (!res?.success) throw new Error(res?.error || 'Reload failed');
      baseline.current.set(activeTab.path, tabStore.getContent(activeTab.id));
      if (res.run) await executeRun({ name: res.run.name, command: res.run.command, args: res.run.args, cwd: res.run.cwd });
      else notify(res.message || 'Project reloaded');
      window.dispatchEvent(new CustomEvent('jetide:build-reloaded'));
    } catch (e: any) {
      notify(`✗ ${e?.message ?? e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="absolute top-2 right-6 z-20 flex items-center gap-2 pl-3 pr-1.5 py-1 rounded border border-jb-border bg-jb-menu shadow-xl text-[12px] text-jb-text select-none">
      <RefreshCw className={`w-3.5 h-3.5 text-jb-blue ${busy ? 'animate-spin' : ''}`} />
      <span>{kind.label}</span>
      <button disabled={busy} onClick={() => void apply()} className="px-2 py-0.5 rounded bg-jb-blue text-white hover:bg-jb-blue/90 disabled:opacity-50">
        {kind.action}
      </button>
      <button onClick={() => setHidden(current)} title="Dismiss" className="p-0.5 rounded text-jb-textDim hover:text-white hover:bg-jb-hover">
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};
