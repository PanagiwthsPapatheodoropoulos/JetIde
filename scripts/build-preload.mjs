import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve('electron/preload.cjs');
const distCjs = path.resolve('dist-electron/preload.cjs');
const distJs = path.resolve('dist-electron/preload.js');

if (fs.existsSync(src)) {
  fs.mkdirSync(path.dirname(distCjs), { recursive: true });
  fs.copyFileSync(src, distCjs);
  fs.copyFileSync(src, distJs);
}
