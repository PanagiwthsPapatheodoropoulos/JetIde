import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);
let iconv: any = null;
let jschardet: any = null;
try { iconv = nodeRequire('iconv-lite'); } catch {}
try { jschardet = nodeRequire('jschardet'); } catch {}

export interface TextFile { text: string; encoding: string; bom: boolean }
export type Decoded = TextFile | { binary: true } | { error: string };

const norm = (e: string): string => {
  const l = e.toLowerCase().replace(/_/g, '-');
  return l === 'utf-8' ? 'utf8' : l === 'utf-16le' ? 'utf16le' : l === 'utf-16be' ? 'utf16be' : l;
};

/** UTF-8 first (strict), BOM-aware, then detection via jschardet, always decoded with iconv-lite. `forced` re-decodes with a chosen encoding. */
export function decodeBuffer(buf: Buffer, forced?: string): Decoded {
  let bom = false;
  let body = buf;
  let bomEnc = '';
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) { bom = true; body = buf.subarray(3); bomEnc = 'utf8'; }
  else if (buf[0] === 0xff && buf[1] === 0xfe) { bom = true; body = buf.subarray(2); bomEnc = 'utf16le'; }
  else if (buf[0] === 0xfe && buf[1] === 0xff) { bom = true; body = buf.subarray(2); bomEnc = 'utf16be'; }

  if (forced) {
    const f = norm(forced);
    if (f === 'utf8') return { text: new TextDecoder('utf-8').decode(body), encoding: 'utf8', bom: bom && bomEnc === 'utf8' };
    if (!iconv || !iconv.encodingExists(f)) return { error: `Encoding '${forced}' is not available${iconv ? '' : ' (npm i iconv-lite)'}` };
    return { text: iconv.decode(buf, f), encoding: f, bom: bom && f.startsWith('utf') };
  }
  if (bomEnc === 'utf16le' || bomEnc === 'utf16be') {
    if (!iconv) return { error: 'UTF-16 file: install iconv-lite (npm i iconv-lite) to open it' };
    return { text: iconv.decode(body, bomEnc), encoding: bomEnc, bom: true };
  }
  if (buf.subarray(0, 8000).includes(0)) return { binary: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body), encoding: 'utf8', bom };
  } catch { /* not UTF-8 */ }
  if (!iconv) return { error: 'File is not valid UTF-8. Install iconv-lite (npm i iconv-lite) to open legacy encodings.' };
  let guess = 'windows-1252';
  if (jschardet) {
    const d = jschardet.detect(buf.subarray(0, 131072));
    const g = d?.encoding ? norm(String(d.encoding)) : '';
    if (g && (d.confidence ?? 0) >= 0.5 && iconv.encodingExists(g)) guess = g;
  }
  return { text: iconv.decode(buf, guess), encoding: guess, bom: false };
}

/** Throws (status 422) rather than silently writing '?' for characters the target encoding cannot hold. */
export function encodeText(text: string, encoding: string, bom: boolean): Buffer {
  const e = norm(encoding || 'utf8');
  if (e === 'utf8') return Buffer.from((bom ? '\uFEFF' : '') + text, 'utf8');
  if (!iconv || !iconv.encodingExists(e)) {
    throw Object.assign(new Error(`Cannot save as ${encoding}: ${iconv ? 'unknown encoding' : 'iconv-lite is not installed'}`), { status: 422 });
  }
  const out: Buffer = iconv.encode(text, e, { addBOM: bom });
  if (!e.startsWith('utf') && iconv.decode(out, e) !== text) {
    throw Object.assign(new Error(`Some characters cannot be saved as ${encoding}. Convert the file to UTF-8 instead.`), { status: 422 });
  }
  return out;
}

export async function readTextFile(file: string, forced?: string): Promise<TextFile | null> {
  try {
    const d = decodeBuffer(await fs.promises.readFile(file), forced);
    return 'text' in d ? d : null;
  } catch { return null; }
}

/** temp file in the same folder + rename: a crash or a full disk can never leave a half-written file. */
export async function atomicWrite(file: string, data: Buffer): Promise<void> {
  let target = file;
  try { target = await fs.promises.realpath(file); } catch {}          // keep symlinks intact
  const tmp = path.join(path.dirname(target), `.jetide-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  let mode: number | undefined;
  try { mode = (await fs.promises.stat(target)).mode & 0o777; } catch {}
  try {
    await fs.promises.writeFile(tmp, data, mode !== undefined ? { mode } : undefined);
    await fs.promises.rename(tmp, target);
  } catch (e: any) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    if (['EPERM', 'EBUSY', 'EXDEV', 'EACCES'].includes(e?.code)) { await fs.promises.writeFile(target, data); return; }   // locked file / other drive: plain write
    throw e;
  }
}
