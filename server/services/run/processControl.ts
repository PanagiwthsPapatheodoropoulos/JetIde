import { execFile, ChildProcess } from 'child_process';
import * as fs from 'fs';
import { WebSocket } from 'ws';
import { killProcessTree } from '../../platform/platform';
import { killContainerRun } from '../../projects/devcontainer';

export interface DockerRunInfo {
  isCompose?: boolean;
  composeFile?: string;
  cwd?: string;
  containerName?: string;
  cidFile?: string;
}

export interface ResolvedRun {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  temps: string[];
}

export interface RunCtx {
  ws: string;
  library: any[];
  myRun: number;
  epoch: number;
  started: boolean;
  banner?: string;
}

let activeRunProcess: ChildProcess | null = null;   // the most recently started process (receives console stdin)
export const runProcs = new Set<ChildProcess>();    // every running process (a compound run starts several)
export const activeContainerRuns = new Map<ChildProcess, { containerId: string; runId: string }>();
export const activeDockerRuns = new Map<ChildProcess, DockerRunInfo>();
export const runNames = new Map<ChildProcess, string>();    // process -> configuration name (Single instance only)
export const runnerClients = new Set<WebSocket>();

let runStartTime = 0;
let runSeq = 0;
let stopEpoch = 0;                                  // bumped by Stop / a replacing run: pipelines that started earlier abort silently

export const getActiveRunProcess = (): ChildProcess | null => activeRunProcess;
export const setActiveRunProcess = (p: ChildProcess | null): void => { activeRunProcess = p; };
export const getRunStartTime = (): number => runStartTime;
export const setRunStartTime = (t: number): void => { runStartTime = t; };
export const getRunSeq = (): number => runSeq;
export const incRunSeq = (): number => ++runSeq;
export const getStopEpoch = (): number => stopEpoch;
export const incStopEpoch = (): number => ++stopEpoch;

export async function stopDockerRun(d: DockerRunInfo): Promise<void> {
  const cwd = d.cwd || process.cwd();
  if (d.isCompose) {
    await new Promise<void>((res) => {
      const args = ['compose'];
      if (d.composeFile) args.push('-f', d.composeFile);
      args.push('stop', '-t', '2');
      const child = execFile('docker', args, { cwd, windowsHide: true }, (err) => {
        if (err) {
          const cArgs = [...(d.composeFile ? ['-f', d.composeFile] : []), 'stop', '-t', '2'];
          execFile('docker-compose', cArgs, { cwd, windowsHide: true }, () => res());
        } else {
          res();
        }
      });
      setTimeout(() => {
        if (child.pid) killProcessTree(child.pid);
        res();
      }, 5000);
    });
  } else {
    let name = d.containerName;
    if (!name && d.cidFile) {
      try {
        if (fs.existsSync(d.cidFile)) name = fs.readFileSync(d.cidFile, 'utf8').trim();
      } catch {}
    }
    if (name) {
      await new Promise<void>((res) => {
        const child = execFile('docker', ['stop', '-t', '2', name!], { cwd, windowsHide: true }, () => res());
        setTimeout(() => {
          if (child.pid) killProcessTree(child.pid);
          res();
        }, 5000);
      });
    }
  }
}

export function cleanupAllRunsOnExit(): void {
  for (const [, dRun] of activeDockerRuns) void stopDockerRun(dRun);
  for (const [, cRun] of activeContainerRuns) killContainerRun(cRun.containerId, cRun.runId);
  for (const p of runProcs) killProcessTree(p.pid);
}

export function setupRunnerSession(ws: WebSocket) {
  ws.on('error', () => {});
  runnerClients.add(ws);
  ws.on('close', () => runnerClients.delete(ws));
  try { ws.send(JSON.stringify({ type: 'state', running: runProcs.size > 0 })); } catch {}
}

export function broadcastRunOutput(type: 'stdout' | 'stderr' | 'exit' | 'start' | 'banner' | 'state', data?: any) {
  const payload = JSON.stringify({ type, ...data });
  for (const c of runnerClients) if (c.readyState === WebSocket.OPEN) c.send(payload);
}
