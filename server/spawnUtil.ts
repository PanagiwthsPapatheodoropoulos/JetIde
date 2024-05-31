/** Windows cannot spawn .cmd/.bat directly, and `shell: true` + an args array is deprecated (Node DEP0190: args are only concatenated, not escaped).
 *  Returns what to hand to spawn()/execFile(): .cmd/.bat go through cmd.exe with every argument quoted here. */
const winQuote = (a: string) => (a === '' || /[\s"&|<>^()%!,;=]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

export function resolveSpawn(file: string, args: string[]): { file: string; args: string[]; verbatim: boolean } {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[file, ...args].map(winQuote).join(' ')}"`], verbatim: true };
  }
  return { file, args, verbatim: false };
}
