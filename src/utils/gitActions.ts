import { promptDialog, alertDialog } from './dialogs';

export async function cloneRepository(open: (path: string) => void): Promise<void> {
  const repoUrl = await promptDialog('Enter Git repository URL (https://github.com/user/repo.git):');
  if (!repoUrl?.trim()) return;
  try {
    const env = (await (await fetch('/api/env/detect')).json().catch(() => ({})))?.env;
    const repoName = repoUrl.trim().split('/').pop()?.replace(/\.git$/i, '') || 'repo';
    const defaultParent = env?.desktop || env?.home || '';
    const parent = await promptDialog('Clone into folder:', defaultParent ? `${defaultParent}/${repoName}` : repoName);
    if (!parent?.trim()) return;
    const res = await fetch('/api/git/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: (() => {
        const target = parent.trim().replace(/[\\/]+$/, '');
        const i = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
        return JSON.stringify({ url: repoUrl.trim(), parentDir: i > 0 ? target.slice(0, i) : target, name: target.slice(i + 1) });
      })(),
    });
    const data = await res.json();
    if (data.success && data.path) open(data.path);
    else await alertDialog({ title: 'Git Clone Failed', message: data.error || data.output || 'Git clone failed', icon: 'danger' });
  } catch (e: any) {
    await alertDialog({ title: 'Git Clone Failed', message: `Git Clone failed: ${e.message}`, icon: 'danger' });
  }
}
