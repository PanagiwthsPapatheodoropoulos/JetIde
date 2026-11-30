import * as path from 'path';
import { fileURLToPath } from 'url';
import { syncToHost } from '../platform/hostSync';

export const normPathKey = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
/** Files the user opened on purpose (Ctrl+O, Open File dialog, reading a tab). */
export const openedFiles = new Set<string>();
const allowed = new Set<string>();

/** Locations a language server / the debugger handed to the editor (stdlib, crates, GOPATH, SDK sources...). */
export function allowRead(p: string | undefined | null): void {
  if (!p) return;
  let abs = p;
  if (p.startsWith('file:')) { try { abs = fileURLToPath(p); } catch { return; } }
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return;          // jdt://, http:// ... are not files
  const k = normPathKey(abs);
  if (allowed.has(k)) return;                 // already known here AND in the host: no chatter
  if (allowed.size > 5000) allowed.clear();
  allowed.add(k);
  syncToHost('allow', abs);
}
export const readAllowed = (abs: string): boolean => allowed.has(normPathKey(abs));
