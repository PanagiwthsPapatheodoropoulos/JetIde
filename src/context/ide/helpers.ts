import { GitFileStatus, GitStatus, RunConfig } from '../../types/ide';
import { confirmDialog } from '../../utils/dialogs';
import { readEffectiveSettings } from '../../utils/editorSettings';

/** Opens the Push dialog (hosted in App.tsx). Stable identity, so effects depending on it never re-subscribe. */
export const requestPush = async (): Promise<void> => {
  window.dispatchEvent(new CustomEvent('jetide:open-push'));
};

let cachedAutoSave: { mode: 'off' | 'afterDelay' | 'onFocusLoss'; delay: number } | null = null;
export function readAutoSave(): { mode: 'off' | 'afterDelay' | 'onFocusLoss'; delay: number } {
  if (cachedAutoSave) return cachedAutoSave;
  try {
    const s = readEffectiveSettings();
    const mode = s.autoSave === 'off' || s.autoSave === 'onFocusLoss' ? s.autoSave : 'afterDelay';
    cachedAutoSave = { mode, delay: Math.min(60_000, Math.max(200, Number(s.autoSaveDelay) || 800)) };
    return cachedAutoSave;
  } catch {
    cachedAutoSave = { mode: 'afterDelay', delay: 800 };
    return cachedAutoSave;
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('jetide:settings-changed', () => { cachedAutoSave = null; });
}

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;
export const PDF_EXT = /\.pdf$/i;

// A tab dragged out into its own window arrives as `/?newwin=1&open=<workspace>&file=<path>` (read before the provider clears the query).
export const BOOT_FILE: string | null = (() => {
  if (typeof window === 'undefined' || new URLSearchParams(window.location.search).get('newwin') !== '1') return null;
  try { const f = localStorage.getItem('jb_pending_file'); localStorage.removeItem('jb_pending_file'); return f || null; } catch { return null; }
})();

export let bootFileConsumed = false;
export function markBootFileConsumed(): void {
  bootFileConsumed = true;
}

export const normPath = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** Read-only / decompiled classification shared by openFile and tab restore. */
export function classifyFile(filePath: string, o?: { isReadOnly?: boolean; isDecompiled?: boolean; decompiledBanner?: string }) {
  const isDecompiled = o?.isDecompiled ?? (
    filePath.includes('.jetide') && (filePath.endsWith('.class.java') || filePath.includes('decompiled'))
  );
  const isLibraryPath =
    /(^|[\\/])(node_modules|site-packages|dist-packages|\.jetide[\\/]libraries)([\\/]|$)/i.test(filePath) ||
    /[\\/]lib[\\/]python[\d.]*[\\/]/i.test(filePath) ||
    /[\\/]Python\d+[\\/]Lib[\\/]/i.test(filePath);
  return {
    isDecompiled,
    isReadOnly: o?.isReadOnly ?? (isDecompiled || isLibraryPath || filePath.endsWith('.class')),
    decompiledBanner: o?.decompiledBanner ?? (
      isDecompiled ? 'Decompiled from bytecode - source code not attached.' : isLibraryPath ? 'Library source - read-only.' : undefined
    ),
  };
}

export const grants = new Map<string, Promise<void>>();
export const ensureGranted = (ws: string): Promise<void> => {
  if (!ws) return Promise.resolve();
  let p = grants.get(ws);
  if (!p) {
    p = fetch('/api/fs/grant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: ws }),
    }).then((r) => {
      if (!r.ok) { grants.delete(ws); throw new Error('Grant failed'); }
    }).catch((err) => {
      grants.delete(ws);
      throw err;
    });
    grants.set(ws, p);
  }
  return p;
};

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Project-file ("shared") configurations must be approved once per exact content. Key is NOT jetide_* so it never syncs to other machines. */
export async function ensureRunTrust(cfg: RunConfig, library: RunConfig[], ws: string): Promise<boolean> {
  const wanted = new Set<string>([cfg.name, ...(cfg.compound ?? []), ...(cfg.beforeLaunch ?? []).filter((t) => t.kind === 'config' && t.configName).map((t) => t.configName!)]);
  const shared = [cfg, ...library.filter((c) => c !== cfg && wanted.has(c.name))].filter((c) => c.shared === true);
  const keys = await Promise.all(shared.map(async (c) => ({ c, key: `jb_runtrust_${ws}_${await sha256Hex(JSON.stringify(c))}` })));
  const fresh = keys.filter(({ key }) => { try { return !localStorage.getItem(key); } catch { return true; } });
  if (!fresh.length) return true;
  const ok = await confirmDialog({
    title: 'Run configuration from the project file?',
    message: `This project's .jetide/runConfigurations.json wants to run commands on your machine:\n\n${fresh.map(({ c }) => JSON.stringify(c, null, 1).slice(0, 600)).join('\n---\n')}\n\nOnly continue if you trust this project.`,
    okText: 'Trust & Run',
    danger: true,
  });
  if (ok) for (const { key } of fresh) { try { localStorage.setItem(key, '1'); } catch {} }
  return ok;
}

export function buildFolderStatusMap(gitStatus: GitStatus | null, workspacePath: string): Map<string, GitFileStatus> {
  const folders = new Map<string, GitFileStatus>();
  if (!gitStatus?.isGit || !gitStatus?.fileStatuses) return folders;

  const rank: Record<GitFileStatus, number> = {
    conflicted: 5,
    modified: 4,
    added: 3,
    untracked: 2,
    deleted: 1,
    ignored: 0,
  };

  const repoNorm = (gitStatus.repoPath || workspacePath || '').replace(/\\/g, '/').replace(/\/+$/, '');

  const applyFolder = (folderPath: string, st: GitFileStatus) => {
    const prev = folders.get(folderPath);
    if (!prev || (rank[st] ?? 0) > (rank[prev] ?? 0)) {
      folders.set(folderPath, st);
    }
  };

  for (const [rawPath, st] of Object.entries(gitStatus.fileStatuses)) {
    if (st === 'ignored') continue;
    const norm = rawPath.replace(/\\/g, '/');
    const fullPath = norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)
      ? norm
      : (repoNorm ? `${repoNorm}/${norm}` : norm);

    let dir = fullPath.substring(0, fullPath.lastIndexOf('/'));
    while (dir && dir.length >= repoNorm.length) {
      applyFolder(dir, st);
      applyFolder(dir.toLowerCase(), st);
      if (repoNorm && dir.startsWith(repoNorm)) {
        const relDir = dir.substring(repoNorm.length).replace(/^\//, '');
        if (relDir) {
          applyFolder(relDir, st);
          applyFolder(relDir.toLowerCase(), st);
        }
      }
      const nextSlash = dir.lastIndexOf('/');
      if (nextSlash <= 0) break;
      dir = dir.substring(0, nextSlash);
    }
  }
  return folders;
}

export function computeGitFileStatus(
  targetPath: string,
  gitStatus: GitStatus | null,
  workspacePath: string,
  folderStatusMap: Map<string, GitFileStatus>
): GitFileStatus | null {
  if (!gitStatus?.isGit || !gitStatus?.fileStatuses) return null;
  const map = gitStatus.fileStatuses;

  if (map[targetPath]) return map[targetPath];
  const normForward = targetPath.replace(/\\/g, '/');
  if (map[normForward]) return map[normForward];
  const normBack = targetPath.replace(/\//g, '\\');
  if (map[normBack]) return map[normBack];

  let rel: string | undefined;
  const repoPath = gitStatus.repoPath || workspacePath;
  if (repoPath) {
    const repoNorm = repoPath.replace(/\\/g, '/');
    if (normForward.startsWith(repoNorm)) {
      rel = normForward.substring(repoNorm.length).replace(/^\//, '');
      if (map[rel]) return map[rel];
      const relBack = rel.replace(/\//g, '\\');
      if (map[relBack]) return map[relBack];
    }
  }

  // Check if targetPath is a folder containing changed files
  const folderHit =
    folderStatusMap.get(normForward) ??
    folderStatusMap.get(normForward.toLowerCase()) ??
    (rel ? (folderStatusMap.get(rel) ?? folderStatusMap.get(rel.toLowerCase())) : undefined);
  if (folderHit) return folderHit;

  // Untracked / ignored folders are listed as a single entry: their children inherit that status.
  const floor = (gitStatus.repoPath || '').replace(/\\/g, '/').length;
  let cur = normForward.replace(/\/+$/, '');
  for (let i = cur.lastIndexOf('/'); i > floor && i > 0; i = cur.lastIndexOf('/')) {
    cur = cur.slice(0, i);
    const st = map[cur] ?? map[cur.replace(/\//g, '\\')];
    if (st === 'untracked' || st === 'ignored') return st;
  }

  return null;
}
