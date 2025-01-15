const CANDIDATES = [
  'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Cascadia Mono', 'Consolas', 'Menlo', 'Monaco', 'SF Mono',
  'Source Code Pro', 'Hack', 'Inconsolata', 'IBM Plex Mono', 'Roboto Mono', 'Ubuntu Mono', 'DejaVu Sans Mono',
  'Liberation Mono', 'Courier New', 'Lucida Console', 'Iosevka', 'Victor Mono', 'Noto Sans Mono', 'Geist Mono',
  'Monaspace Neon', 'Anonymous Pro', 'Space Mono', 'Droid Sans Mono', 'MesloLGS NF', 'FiraCode Nerd Font', 'Hack Nerd Font',
];
let cache: Promise<string[]> | null = null;

/** Installed fonts: the Local Font Access API when available (Chromium/Electron), otherwise canvas width probing. */
export function listFonts(): Promise<string[]> {
  return (cache ??= load());
}

async function load(): Promise<string[]> {
  const found = new Set<string>();
  try {
    const q = (window as any).queryLocalFonts;
    if (typeof q === 'function') for (const f of await q.call(window)) found.add(f.family);
  } catch { /* permission denied: use the probe below */ }
  if (found.size === 0) {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const sample = 'mmmmmmmmmmlliWW@#0O';
    const width = (font: string) => { ctx.font = `72px ${font}`; return ctx.measureText(sample).width; };
    const bases = ['monospace', 'serif', 'sans-serif'];
    const ref = bases.map(width);
    for (const c of CANDIDATES) if (bases.some((b, i) => width(`"${c}", ${b}`) !== ref[i])) found.add(c);
  }
  found.add('JetBrains Mono');
  return [...found].sort((a, b) => a.localeCompare(b));
}
