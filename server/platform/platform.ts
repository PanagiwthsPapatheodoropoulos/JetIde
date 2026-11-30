import { execFile, spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveOnPathSync } from '../lspBootstrap/lspBootstrap';
import { withProjectVenv } from '../terminal/venvEnv';
import { getTerminalProfile, listTerminalProfiles } from '../terminal/terminalProfiles';

const IS_WIN = process.platform === 'win32';

export function killProcessTree(pid?: number, cb?: () => void): void {
  if (!pid) { cb?.(); return; }
  if (IS_WIN) {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => cb?.());
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
    cb?.();
  }
}

export function revealInFileManager(target: string): void {
  if (!target || !fs.existsSync(target)) return;
  if (IS_WIN) spawn('explorer.exe', ['/select,', path.resolve(target)], { detached: true, stdio: 'ignore' }).unref();
  else if (process.platform === 'darwin') execFile('open', ['-R', target], () => {});
  else execFile('xdg-open', [fs.statSync(target).isDirectory() ? target : path.dirname(target)], () => {});
}

export function pickPath(kind: 'folder' | 'file', title: string): Promise<string | null> {
  return new Promise((resolve) => {
    const done = (out: string) => {
      const p = out.trim().split(/\r?\n/).pop() || '';
      resolve(p && fs.existsSync(p) ? p : null);
    };
    if (IS_WIN) {
      const utf8 = `[Console]::OutputEncoding=(New-Object System.Text.UTF8Encoding $false);`;   // otherwise non-ASCII paths come back as mojibake and existsSync() fails
      const ps = kind === 'folder'
        ? `${utf8} Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description=$env:JETIDE_TITLE; if($d.ShowDialog() -eq 'OK'){[Console]::Out.Write($d.SelectedPath)}`
        : `${utf8} Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Title=$env:JETIDE_TITLE; if($d.ShowDialog() -eq 'OK'){[Console]::Out.Write($d.FileName)}`;
      execFile('powershell', ['-NoLogo', '-NoProfile', '-STA', '-Command', ps],
        { windowsHide: true, env: { ...process.env, JETIDE_TITLE: title } }, (_e, so) => done(String(so)));
    } else if (process.platform === 'darwin') {
      execFile('osascript', ['-e', `POSIX path of (choose ${kind === 'folder' ? 'folder' : 'file'} with prompt ${JSON.stringify(title)})`],
        (_e, so) => done(String(so)));
    } else {
      execFile('zenity', ['--file-selection', `--title=${title}`, ...(kind === 'folder' ? ['--directory'] : [])], (e, so) => {
        if (!e || (e as any).code !== 'ENOENT') return done(String(so));   // cancelled is not "zenity missing": only fall back to kdialog when it isn't installed
        execFile('kdialog', [kind === 'folder' ? '--getexistingdirectory' : '--getopenfilename', os.homedir()], (_e2, so2) => done(String(so2)));
      });
    }
  });
}

function findGitBash(): string | null {
  if (!IS_WIN) return resolveOnPathSync('bash');
  const git = resolveOnPathSync('git');
  const fromGit = git ? path.join(path.dirname(path.dirname(git)), 'bin', 'bash.exe') : '';
  return [fromGit, 'C:\\Program Files\\Git\\bin\\bash.exe', path.join(os.homedir(), 'AppData\\Local\\Programs\\Git\\bin\\bash.exe')]
    .find((p) => p && fs.existsSync(p)) || null;
}

let cachedShells: { t: number; val: Array<{ id: string; label: string }> } | null = null;
export function detectShells(): Array<{ id: string; label: string }> {
  if (cachedShells && Date.now() - cachedShells.t < 15_000) return cachedShells.val;
  const out: Array<{ id: string; label: string }> = [];
  const has = (b: string) => !!resolveOnPathSync(b);
  if (IS_WIN) {
    if (has('powershell') || has('pwsh')) out.push({ id: 'powershell', label: 'PowerShell' });
    out.push({ id: 'cmd', label: 'Command Prompt' });
    if (findGitBash()) out.push({ id: 'bash', label: 'Git Bash' });
    if (has('wsl')) out.push({ id: 'wsl', label: 'WSL (Linux)' });
  } else {
    for (const s of ['bash', 'zsh', 'fish', 'sh']) if (has(s)) out.push({ id: s, label: s });
    if (has('pwsh')) out.push({ id: 'powershell', label: 'PowerShell' });
  }
  if (has('node')) out.push({ id: 'node', label: 'Node.js (eval)' });
  for (const p of listTerminalProfiles()) out.push({ id: p.id, label: p.label });
  cachedShells = { t: Date.now(), val: out };
  return out;
}

/** Interactive shell command line for a real PTY. */
export function ptyShellFor(shell: string): { file: string; args: string[] } {
  const prof = getTerminalProfile(shell);
  if (prof) return { file: prof.path, args: prof.args };
  switch (shell) {
    case 'bash': return { file: findGitBash() || 'bash', args: ['--login', '-i'] };
    case 'zsh': case 'fish': return { file: resolveOnPathSync(shell) || shell, args: ['-l'] };
    case 'sh': return { file: 'sh', args: ['-i'] };
    case 'cmd': return { file: 'cmd.exe', args: [] };
    case 'wsl': return { file: 'wsl.exe', args: [] };
    case 'node': return { file: resolveOnPathSync('node') || process.execPath, args: [] };
    default:
      // a removed / unknown profile id must not try to launch PowerShell on Linux / macOS
      if (!IS_WIN && shell !== 'powershell') return { file: process.env.SHELL || resolveOnPathSync('bash') || 'sh', args: ['-l'] };
      return { file: resolveOnPathSync('pwsh') || resolveOnPathSync('powershell') || 'powershell', args: ['-NoLogo'] };
  }
}

export function spawnShell(shell: string, command: string, cwd: string): ChildProcess {
  const env = withProjectVenv({ ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '1' }, cwd);
  const base = { cwd, env, windowsHide: true, detached: !IS_WIN };
  const prof = getTerminalProfile(shell);
  if (prof) return spawn(prof.path, [...prof.args, ...prof.commandFlag, command], { ...base, env: { ...env, ...prof.env } });
  switch (shell) {
    case 'bash': return spawn(findGitBash() || 'bash', ['-l', '-c', command], base);
    case 'zsh': case 'fish': case 'sh': return spawn(shell, ['-c', command], base);
    case 'cmd': return spawn('cmd.exe', ['/d', '/s', '/c', `"chcp 65001>nul & ${command}"`], { ...base, windowsVerbatimArguments: true });
    case 'wsl': return spawn('wsl.exe', ['--cd', cwd, '-e', 'bash', '-l', '-c', command], base);
    case 'node': return spawn(resolveOnPathSync('node') || process.execPath, ['-e', command], base);
    default: {
      const ps = resolveOnPathSync('pwsh') || resolveOnPathSync('powershell') || 'powershell';
      const utf8 = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;';
      return spawn(ps, ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', utf8 + command], base);
    }
  }
}

export function resolveDesktopDir(): string {
  const home = os.homedir();
  const candidates = [
    process.env.OneDrive && path.join(process.env.OneDrive, 'Desktop'),
    process.env.OneDriveConsumer && path.join(process.env.OneDriveConsumer, 'Desktop'),
    process.env.XDG_DESKTOP_DIR,
    path.join(home, 'Desktop'),
  ].filter(Boolean) as string[];
  return candidates.find((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }) || home;
}

export function openExternal(target: string): void {
  if (!/^https?:\/\//i.test(target)) return;
  if (IS_WIN) spawn('rundll32', ['url.dll,FileProtocolHandler', target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  else if (process.platform === 'darwin') execFile('open', [target], () => {});
  else execFile('xdg-open', [target], () => {});
}

/** Opens an existing readable preview file (e.g. PDF/image) in the OS default viewer without invoking a shell. */
export function openPreviewFile(target: string): void {
  const resolved = path.resolve(target);
  if (!resolved || !fs.existsSync(resolved)) return;
  if (IS_WIN) spawn('explorer.exe', [resolved], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  else if (process.platform === 'darwin') execFile('open', [resolved], () => {});
  else execFile('xdg-open', [resolved], () => {});
}

/** Moves to the OS recycle bin / trash. Resolves false when none is usable (caller falls back to ~/.jetide/trash). */
export function trashPath(target: string): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (e: unknown) => resolve(!e);
    if (IS_WIN) {
      const ps = `Add-Type -AssemblyName Microsoft.VisualBasic; $p=$env:JETIDE_TARGET; if(Test-Path -LiteralPath $p -PathType Container){[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin')}else{[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin')}`;
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps],
        { windowsHide: true, timeout: 30_000, env: { ...process.env, JETIDE_TARGET: target } }, (e) => done(e));
    } else if (process.platform === 'darwin') {
      execFile('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete POSIX file (item 1 of argv)', '-e', 'end run', target],
        { timeout: 30_000 }, (e) => done(e));
    } else {
      execFile('gio', ['trash', '--', target], { timeout: 30_000 }, (e) => {
        if (!e) return done(null);
        execFile('trash-put', ['--', target], { timeout: 30_000 }, (e2) => done(e2));
      });
    }
  });
}