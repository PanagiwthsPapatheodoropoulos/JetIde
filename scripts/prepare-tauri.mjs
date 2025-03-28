#!/usr/bin/env node
// Prepares what `tauri dev|build` needs: the Node sidecar, and (with --stage) a production-only app tree.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauri = path.join(root, 'src-tauri');
const stage = process.argv.includes('--stage');

// 1. Node sidecar (engines: >=22.13). Use an OFFICIAL nodejs.org build: distro builds link system libs.
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 13)) throw new Error(`Node >= 22.13 required to bundle the sidecar (found ${process.versions.node})`);
const host = /host:\s*(\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
if (!host) throw new Error('rustc not found');
const dest = path.join(tauri, 'binaries', `node-${host}${process.platform === 'win32' ? '.exe' : ''}`);
fs.mkdirSync(path.dirname(dest), { recursive: true });
if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(process.execPath).size) {
  fs.copyFileSync(process.execPath, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`[tauri] sidecar -> ${path.relative(root, dest)}`);
}

// 2. resources/app (the folder must exist even for `tauri dev`)
const app = path.join(tauri, 'resources', 'app');
if (!stage) {
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, '.keep'), '');
  process.exit(0);
}
fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(app, { recursive: true });
for (const d of ['dist', 'dist-server']) {
  if (!fs.existsSync(path.join(root, d))) throw new Error(`${d}/ missing: run the build first`);
  fs.cpSync(path.join(root, d), path.join(app, d), { recursive: true });
}
for (const f of ['package.json', 'package-lock.json']) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(app, f));
// runtime dependencies only: language servers, node-pty, ripgrep ... (no electron / vite / tailwind)
// The language servers are resolved from node_modules at runtime. If they are devDependencies they are NOT in the packaged app
// and the editor silently falls back to Monaco's browser-only checker (false "Cannot find module 'react' / 'fs'").
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const LS_PKGS = ['typescript', 'typescript-language-server', 'pyright', 'vscode-langservers-extracted', '@tailwindcss/language-server', 'yaml-language-server', 'bash-language-server', 'intelephense'];
const devOnly = LS_PKGS.filter((n) => rootPkg.devDependencies?.[n] && !rootPkg.dependencies?.[n]);
if (devOnly.length) throw new Error(`Move these from devDependencies to dependencies (they must ship in the installer): ${devOnly.join(', ')}`);
execSync('npm ci --omit=dev --no-audit --no-fund', { cwd: app, stdio: 'inherit' });
const missing = LS_PKGS.filter((n) => rootPkg.dependencies?.[n] && !fs.existsSync(path.join(app, 'node_modules', n, 'package.json')));
if (missing.length) throw new Error(`Staged app is missing language servers: ${missing.join(', ')}`);
console.log('[tauri] staged', path.relative(root, app));

// Also sync to target/release/app and copy node.exe so target/release/jetide.exe runs standalone
const releaseDir = path.join(tauri, 'target', 'release');
if (fs.existsSync(releaseDir)) {
  const relApp = path.join(releaseDir, 'app');
  fs.rmSync(relApp, { recursive: true, force: true });
  fs.cpSync(app, relApp, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(releaseDir, 'node.exe'));
  console.log('[tauri] synced to target/release/app and copied node.exe');
}
