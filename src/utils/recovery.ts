import { postJson } from './api';

export interface RecoveryItem { path: string; name: string; content: string; ts: number }

export const saveRecovery = (workspace: string, files: Array<{ path: string; content: string }>) =>
  postJson('/api/recovery/save', { workspace, files }).catch(() => {});

export async function listRecovery(workspace: string): Promise<RecoveryItem[]> {
  try {
    const d = await (await fetch(`/api/recovery/list?path=${encodeURIComponent(workspace)}`)).json();
    return d.success ? (d.items as RecoveryItem[]) : [];
  } catch { return []; }
}

export const clearRecovery = (workspace: string) => postJson('/api/recovery/clear', { workspace }).catch(() => {});
