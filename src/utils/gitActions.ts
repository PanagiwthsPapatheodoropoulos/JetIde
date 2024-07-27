import { promptDialog } from './dialogs';

export async function cloneRepository(open: (path: string) => void): Promise<void> {
  const repoUrl = await promptDialog('Enter Git repository URL (https://github.com/user/repo.git):');
  if (!repoUrl?.trim()) return;
  try {
    const env = (await (await fetch('/api/env/detect')).json().catch(() => ({})))?.env;
    const parent = await promptDialog('Clone into folder:', env?.desktop || env?.home || '');
    if (!parent?.trim()) return;
    const res = await fetch('/api/git/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: repoUrl.trim(), parentDir: parent.trim() }),
    });
    const data = await res.json();
    if (data.success && data.path) open(data.path);
    else alert(data.error || data.output || 'Git clone failed');
  } catch (e: any) {
    alert(`Git Clone failed: ${e.message}`);
  }
}
