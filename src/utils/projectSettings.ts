import { setProjectSettingsOverrides } from './editorSettings';

let seq = 0;
/** Loads .jetide/settings.json (+ mapped .vscode/settings.json) of the open project. */
export async function loadProjectSettings(workspacePath: string): Promise<void> {
  const mine = ++seq;
  let next: Record<string, any> = {};
  if (workspacePath) {
    try {
      const d = await (await fetch(`/api/project/settings?path=${encodeURIComponent(workspacePath)}`)).json();
      if (d?.success && d.settings && typeof d.settings === 'object') next = d.settings;
    } catch { return; }                       // backend down: keep what we have
  }
  if (mine !== seq) return;                   // a newer project was opened meanwhile
  if (setProjectSettingsOverrides(next)) window.dispatchEvent(new CustomEvent('jetide:settings-changed'));
}

export async function saveProjectSettings(workspacePath: string, patch: Record<string, unknown>): Promise<boolean> {
  try {
    const d = await (await fetch('/api/project/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace: workspacePath, settings: patch }),
    })).json();
    if (d?.success) await loadProjectSettings(workspacePath);
    return !!d?.success;
  } catch { return false; }
}
