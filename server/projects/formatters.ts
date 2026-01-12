import { spawn } from 'child_process';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../platform/spawnUtil';
import { killProcessTree } from '../platform/platform';

export const FORMATTERS: Record<string, { langs: string[]; bin: string; args: (file: string) => string[] }> = {
  prettier: { langs: ['typescript', 'css', 'html', 'json', 'yaml', 'markdown'], bin: 'prettier', args: (f) => ['--stdin-filepath', f] },
  'clang-format': { langs: ['cpp', 'c'], bin: 'clang-format', args: (f) => [`--assume-filename=${f}`] },
  'google-java-format': { langs: ['java'], bin: 'google-java-format', args: () => ['-'] },
  black: { langs: ['python'], bin: 'black', args: (f) => ['-q', '--stdin-filename', f, '-'] },
  ruff: { langs: ['python'], bin: 'ruff', args: (f) => ['format', '--stdin-filename', f, '-'] },
  gofmt: { langs: ['go'], bin: 'gofmt', args: () => [] },
  rustfmt: { langs: ['rust'], bin: 'rustfmt', args: () => ['--edition', '2021'] },
  shfmt: { langs: ['shell'], bin: 'shfmt', args: (f) => ['--filename', f] },
  ktlint: { langs: ['kotlin'], bin: 'ktlint', args: () => ['--format', '--stdin'] },
  'terraform-fmt': { langs: ['hcl', 'terraform'], bin: 'terraform', args: () => ['fmt', '-'] },
  biome: { langs: ['typescript', 'css', 'json'], bin: 'biome', args: (f) => ['format', `--stdin-file-path=${f}`] },
};

/** { "python": "black" } (keys may carry the "formatter." prefix). Unknown tools / wrong language are dropped. */
export function sanitizeFormatters(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const lang = k.replace(/^formatter\./, '');
      if (typeof v === 'string' && FORMATTERS[v]?.langs.includes(lang)) out[lang] = v;
    }
  }
  return out;
}

export async function externalFormat(o: { formatter: string; filePath: string; code: string; cwd: string }):
  Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const def = FORMATTERS[o.formatter];
  if (!def) return { ok: false, error: `Unknown formatter: ${o.formatter}` };
  const bin = await resolveOnPathAsync(def.bin);
  if (!bin) return { ok: false, error: `Formatter '${def.bin}' was not found on PATH (Settings > Formatting)` };
  return new Promise((resolve) => {
    const sp = resolveSpawn(bin, def.args(o.filePath));
    let out = '', err = '', done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: { ok: true; text: string } | { ok: false; error: string }) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    let child;
    try {
      child = spawn(sp.file, sp.args, { cwd: o.cwd, windowsHide: true, windowsVerbatimArguments: sp.verbatim, env: process.env });
    } catch (e: any) { finish({ ok: false, error: `${def.bin}: ${e.message}` }); return; }
    timer = setTimeout(() => { killProcessTree(child.pid); finish({ ok: false, error: `${def.bin} timed out` }); }, 20_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => { if (out.length < 16 * 1024 * 1024) out += d; });
    child.stderr.on('data', (d: string) => { if (err.length < 64 * 1024) err += d; });
    child.stdin.on('error', () => {});
    child.on('error', (e) => finish({ ok: false, error: `${def.bin}: ${e.message}` }));
    child.on('close', (code) => {
      if (code !== 0) return finish({ ok: false, error: `${def.bin} failed: ${err.trim().split('\n').slice(-2).join(' ') || `exit ${code}`}` });
      if (!out && o.code.trim()) return finish({ ok: false, error: `${def.bin} returned nothing` });   // never wipe a file
      finish({ ok: true, text: out });
    });
    child.stdin.end(o.code);
  });
}
