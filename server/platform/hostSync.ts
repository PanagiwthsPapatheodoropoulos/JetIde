import * as crypto from 'crypto';

// Rust -> Node plumbing key: read once, never inherited by children (terminals, language servers, git...)
const KEY = process.env.JETIDE_INTERNAL_KEY || '';
delete process.env.JETIDE_INTERNAL_KEY;

export function internalOk(v: unknown): boolean {
  if (!KEY || typeof v !== 'string') return false;
  const a = Buffer.from(v), b = Buffer.from(KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** opened / allow: the read-write whitelists (assertWritable / assertReadable live in Rust too).
 *  own-write: the IDE wrote this file itself (the native watcher must not echo it).
 *  excludes: Settings > "Excluded folders" (raw text, the native tree / watcher honour it). */
export type TrustOp = 'active' | 'known' | 'grant' | 'revoke' | 'opened' | 'allow' | 'own-write' | 'excludes';

/** Node -> Rust: the native trust store mirrors every change made here (no-op outside the Tauri shell). */
export function syncToHost(op: TrustOp, p: string): void {
  try { if (typeof process.send === 'function') process.send({ type: 'trust-sync', op, path: p }); } catch {}
}
