import { BoundedMap } from '../platform/boundedMap';
import type { LspDiagnostic, ServerState } from './types';

export const jdkNoticed = new Set<string>();

export const serverMap = new Map<string, ServerState>();
export const fileDiagnostics = new BoundedMap<string, LspDiagnostic[]>(5000);   // was unbounded (large monorepos)
export const fileServerDiags = new BoundedMap<string, Map<string, LspDiagnostic[]>>(5000);
export const diagnosticPaths = new BoundedMap<string, string>(5000);            // fsKey -> the path as the server wrote it (the key is lowercased on Windows)
export const diagnosticsListeners: Array<(uri: string, filePath: string, diagnostics: LspDiagnostic[]) => void> = [];

// Last human-readable failure reason per (normalized) language so the UI can
// show *why* a server is not running instead of silently reporting "Ready".
export const lastErrors = new Map<string, string>();
export const warnedAt = new BoundedMap<string, number>(200);     // throttles repeated identical server errors
// Workspaces where the Lombok java-agent crashed JDT.LS at boot; we retry once without it.
export const lombokBroken = new Set<string>();
// Subscribers (the backend status WebSocket) notified whenever a server changes state.
export const statusListeners = new Set<() => void>();

export const onLspStatusChange = (listener: () => void): (() => void) => {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
};

export const emitStatus = () => statusListeners.forEach((l) => { try { l(); } catch {} });

export const failedServers = new Map<string, number>(); // key -> timestamp of last failure
let shuttingDown = false;
export const getShuttingDown = (): boolean => shuttingDown;
export const setShuttingDown = (v: boolean): void => { shuttingDown = v; };

export const restartCount = new Map<string, number>();
export const spawningServers = new Map<string, Promise<ServerState | null>>(); // key -> active spawn promise

export const failCounts = new Map<string, number>();   // consecutive spawn failures per server key (drives backoff)
export const abortedOnPurpose = new Set<string>();     // boot interrupted by prune / restart: not a failure, no cooldown
export const stoppedOnPurpose = new WeakSet<ServerState>();
export const coldWaited = new Set<string>();           // keys for which one completion already waited for the boot
export const lombokRetried = new Set<string>();
export const lockRetried = new Set<string>();
export const cleanBoot = new Set<string>();            // workspaces whose next JDT.LS start wipes .metadata + config copy
export const cleanBootTried = new Set<string>();
export const retrying = new Set<string>();             // languages that are auto-recovering (status shows "Starting", not "Failed")
export const exitWaiters = new Map<string, Promise<void>>();   // a new spawn waits until the previous JVM is really gone
export const lockedWorkspaces = new Set<string>();

export const pendingBuffers = new Map<string, string>();      // latest editor text per file while its server is still booting
export const hibernated = new Set<string>();

const envIdle = process.env.JETIDE_LSP_IDLE_MIN;
let idleMinutes = envIdle !== undefined && envIdle !== '' ? Number(envIdle) || 0 : 10;   // 0 = never
export const getLspIdleMinutes = (): number => idleMinutes;
export function setLspIdleMinutes(n: number): void { idleMinutes = n; }

let keptWorkspaces: () => string[] = () => [];
export const getKeptWorkspaces = (): (() => string[]) => keptWorkspaces;
/** Other windows' workspaces: their servers must survive when this window opens another project. */
export function setKeptWorkspaces(fn: () => string[]): void { keptWorkspaces = fn; }

export const buildSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
