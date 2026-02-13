import * as crypto from 'crypto';

const PREFIX = 'enc:v1:';
let key: Buffer | null = null;
const raw = process.env.JETIDE_SECRET_KEY;
if (raw && /^[0-9a-f]{64}$/i.test(raw)) key = Buffer.from(raw, 'hex');
delete process.env.JETIDE_SECRET_KEY;          // terminals / language servers must never inherit it

export const secretsEncrypted = (): boolean => !!key;

export function seal(plain: string): string {
  if (!key || !plain) return plain;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function open(value: string | undefined): string {
  if (!value) return '';
  if (!value.startsWith(PREFIX)) return value;                 // legacy plaintext
  if (!key) return '';
  try {
    const buf = Buffer.from(value.slice(PREFIX.length), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}
