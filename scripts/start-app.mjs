import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import path from 'node:path';

const URL_ = `http://localhost:${Number(process.env.JETIDE_WEB_PORT) || 5173}`;

const up = () => new Promise((r) => {
  const q = http.get(`${URL_}/api/health`, (res) => { res.resume(); r(res.statusCode === 200); });
  q.on('error', () => r(false));
  q.setTimeout(1500, () => { q.destroy(); r(false); });
});
for (let i = 0; i < 240 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500));

const env = { ...process.env, JETIDE_DEV_URL: URL_ };
delete env.ELECTRON_RUN_AS_NODE;

let child;
if (existsSync(path.resolve('dist-electron/main.js'))) {
  const electron = createRequire(import.meta.url)('electron');           // path of the electron binary
  child = spawn(electron, ['.'], { stdio: 'inherit', env });
} else {
  const pf = process.env.ProgramFiles, pf86 = process.env['ProgramFiles(x86)'];
  const candidates = process.platform === 'win32'
    ? [`${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`, `${pf}\\Google\\Chrome\\Application\\chrome.exe`, `${pf86}\\Google\\Chrome\\Application\\chrome.exe`]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['google-chrome', 'chromium', 'microsoft-edge'];
  const bin = candidates.find((c) => !c.includes('/') && !c.includes('\\') || existsSync(c));
  if (!bin) { console.error('[jetide] no Electron build and no Chrome/Edge found'); process.exit(1); }
  child = spawn(bin, [`--app=${URL_}`, '--user-data-dir=.jetide-profile', '--window-size=1500,950'], { stdio: 'ignore' });
}
child.on('exit', (code) => process.exit(code ?? 0));       // concurrently -k then stops the server + vite