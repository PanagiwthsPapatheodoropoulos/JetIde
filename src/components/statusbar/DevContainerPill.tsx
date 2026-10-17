import React, { useCallback, useEffect, useState } from 'react';
import { Box } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { confirmDialog } from '../../utils/dialogs';

interface St { available: boolean; running: boolean; building: boolean; name?: string }

/** [Dev Container: <name>] / [Local Workspace]: only shown when the project has a devcontainer.json. */
export const DevContainerPill: React.FC = () => {
  const { workspacePath, notify } = useIDE();
  const [st, setSt] = useState<St | null>(null);

  const load = useCallback(async () => {
    if (!workspacePath) { setSt(null); return; }
    try {
      const d = await (await fetch(`/api/devcontainer/status?path=${encodeURIComponent(workspacePath)}`)).json();
      setSt(d.success ? d : null);
    } catch { setSt(null); }
  }, [workspacePath]);

  useEffect(() => { setSt(null); void load(); }, [load]);
  useEffect(() => {
    if (!st?.building) return;
    const t = setInterval(() => void load(), 2500);       // follows the build until the backend reports it finished
    return () => clearInterval(t);
  }, [st?.building, load]);

  if (!st?.available) return null;

  const click = async () => {
    if (st.building) return;
    try {
      if (!st.running) {
        const ok = await confirmDialog({
          title: 'Dev Container',
          message: 'Reopen this project in its dev container?\n\nJetIDE builds / starts the container from .devcontainer/devcontainer.json and runs its lifecycle commands inside it. New terminals and Run commands will execute in the container.',
          okText: 'Reopen in Container',
        });
        if (!ok) return;
        const promptTrust = async (data: any) => {
          const cmds = Array.isArray(data.commands) && data.commands.length ? `\n\nLifecycle commands:\n• ${data.commands.join('\n• ')}` : '';
          const trustOk = await confirmDialog({
            title: 'Trust Dev Container Configuration?',
            message: `This repository defines lifecycle commands to run inside the container.${cmds}\n\nDo you want to trust this dev container configuration?`,
            okText: 'Trust and Start',
          });
          if (!trustOk) return;
          await postJson('/api/devcontainer/up', { workspace: workspacePath, trust: true });
          setSt({ ...st, building: true });
        };

        try {
          const res: any = await postJson('/api/devcontainer/up', { workspace: workspacePath });
          if (res?.needsTrust) await promptTrust(res);
          else setSt({ ...st, building: true });
        } catch (err: any) {
          if (err?.data?.needsTrust) await promptTrust(err.data);
          else throw err;
        }
      } else {
        const ok = await confirmDialog({
          title: 'Stop Dev Container',
          message: `Stop and remove the dev container "${st.name}"?\n\nTerminals and Run go back to your machine. Files are not affected.`,
          okText: 'Stop Container',
          danger: true,
        });
        if (!ok) return;
        await postJson('/api/devcontainer/down', { workspace: workspacePath });
        await load();
      }
    } catch (e: any) { notify(`✗ ${e.message}`); }
  };

  const label = st.building ? 'Starting dev container…' : st.running ? `Dev Container: ${st.name}` : 'Local Workspace';
  return (
    <button
      onClick={click}
      title={st.running ? 'Terminals and Run execute in the container. Click to stop it.' : 'Click to reopen in the dev container'}
      className={`flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-jb-panel/80 hover:text-white transition-colors ${st.running ? 'text-jb-green' : st.building ? 'text-jb-amber animate-pulse' : ''}`}
    >
      <Box className="w-3 h-3" />
      <span>{label}</span>
    </button>
  );
};
