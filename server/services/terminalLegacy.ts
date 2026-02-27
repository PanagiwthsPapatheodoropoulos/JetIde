import { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { WebSocket } from 'ws';
import { defaultDesktopDir } from '../core/state';
import { killProcessTree, detectShells, spawnShell } from '../platform/platform';

export function setupTerminalSession(ws: WebSocket, clientCwd?: string, clientShell?: string) {
  ws.on('error', () => {});
  let currentCwd = clientCwd && fs.existsSync(clientCwd) ? clientCwd : (fs.existsSync(defaultDesktopDir) ? defaultDesktopDir : process.cwd());
  const selectedShell = (clientShell || detectShells()[0]?.id || 'sh').toLowerCase();
  let activeProc: ChildProcess | null = null;

  // Send initial session state to terminal
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'init', cwd: currentCwd, shell: selectedShell }));
  }

  ws.on('message', (msg: string | Buffer) => {
    try {
      const parsed = JSON.parse(msg.toString());

      if (parsed.type === 'init') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'init', cwd: currentCwd, shell: selectedShell }));
        }
      } else if (parsed.type === 'exec') {
        const rawCmd = (parsed.command || '').trim();
        if (parsed.cwd && fs.existsSync(parsed.cwd)) {
          currentCwd = parsed.cwd;
        }

        if (!rawCmd) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'exit', code: 0, cwd: currentCwd }));
          }
          return;
        }

        // Handle internal cd / Set-Location
        const hasOperators = /&&|\|\||[;|<>&]/.test(rawCmd);
        const cdMatch = hasOperators ? null : rawCmd.match(/^(?:cd|chdir|Set-Location)(?:\s+(?:\/d\s+)?(.*))?$/i);
        if (cdMatch) {
          let target = (cdMatch[1] || '~').replace(/^["']|["']$/g, '').trim();
          if (target === '~') target = os.homedir();
          if (/^\/[a-zA-Z]\//.test(target)) {
            target = target.charAt(1) + ':' + target.substring(2);
          }
          const resolved = path.isAbsolute(target) ? target : path.resolve(currentCwd, target);
          if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
            currentCwd = resolved;
            ws.send(JSON.stringify({ type: 'exit', code: 0, cwd: currentCwd }));
          } else {
            ws.send(JSON.stringify({
              type: 'stderr',
              data: `Cannot find path '${resolved}' because it does not exist.\r\n`
            }));
            ws.send(JSON.stringify({ type: 'exit', code: 1, cwd: currentCwd }));
          }
          return;
        }

        // Handle internal cls / clear
        if (rawCmd.toLowerCase() === 'cls' || rawCmd.toLowerCase() === 'clear') {
          ws.send(JSON.stringify({ type: 'clear' }));
          ws.send(JSON.stringify({ type: 'exit', code: 0, cwd: currentCwd }));
          return;
        }

        // Terminate any previous hanging process for this session
        if (activeProc && activeProc.pid) {
          killProcessTree(activeProc.pid);
          activeProc = null;
        }

        // Execute command via chosen shell
        const proc: ChildProcess = spawnShell(selectedShell, rawCmd, currentCwd);
        activeProc = proc;
        proc.stdin?.on('error', () => {});
        proc.stdout?.setEncoding('utf8');
        proc.stderr?.setEncoding('utf8');

        proc.stdout?.on('data', (data) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stdout', data: String(data) }));
          }
        });

        proc.stderr?.on('data', (data) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stderr', data: String(data) }));
          }
        });

        proc.on('close', (code) => {
          activeProc = null;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'exit', code: code ?? 0, cwd: currentCwd }));
          }
        });
      } else if (parsed.type === 'stdin') {
        if (activeProc && activeProc.stdin) {
          activeProc.stdin.write(parsed.data);
        }
      } else if (parsed.type === 'interrupt') {
        if (activeProc && activeProc.pid) {
          killProcessTree(activeProc.pid);
        }
      } else if (parsed.type === 'complete') {
        const baseCwd = parsed.cwd && fs.existsSync(parsed.cwd) ? parsed.cwd : currentCwd;
        const raw = String(parsed.prefix || '').replace(/^["']/, '');
        const lastSep = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
        const dirPart = lastSep >= 0 ? raw.slice(0, lastSep + 1) : '';
        const namePart = raw.slice(lastSep + 1).toLowerCase();
        const sep = dirPart.includes('\\') ? '\\' : dirPart.includes('/') ? '/' : path.sep;
        try {
          const dir = path.resolve(baseCwd, dirPart.replace(/^~(?=[\\/]|$)/, os.homedir()) || '.');
          const matches = fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.name.toLowerCase().startsWith(namePart))
            .map((e) => {
              const full = dirPart + e.name + (e.isDirectory() ? sep : '');
              return /\s/.test(full) ? `"${full}"` : full;
            });
          ws.send(JSON.stringify({ type: 'complete', matches }));
        } catch {}
      }
    } catch (e) {
      console.error('Terminal session error', e);
    }
  });

  ws.on('close', () => {
    if (activeProc && activeProc.pid) {
      killProcessTree(activeProc.pid);
      activeProc = null;
    }
  });
}
