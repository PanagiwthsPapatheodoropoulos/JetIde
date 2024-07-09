import { getTerminalTheme } from '../theme/themeManager';

const ANSI_NAMES: Record<number, string> = {
  30: 'black', 31: 'red', 32: 'green', 33: 'yellow', 34: 'blue', 35: 'magenta', 36: 'cyan', 37: 'white',
  90: 'brightBlack', 91: 'brightRed', 92: 'brightGreen', 93: 'brightYellow', 94: 'brightBlue', 95: 'brightMagenta', 96: 'brightCyan', 97: 'brightWhite',
};

function themeColor(code: number): string | undefined {
  const name = ANSI_NAMES[code];
  if (!name) return undefined;
  const theme = getTerminalTheme() as Record<string, string>;
  return theme ? theme[name] : undefined;
}

const FALLBACK_COLORS: Record<number, string> = {
  30: '#6f737a', 31: '#db5860', 32: '#59a869', 33: '#e09f3e', 34: '#3574f0', 35: '#b388ff', 36: '#29b6f6', 37: '#dfe1e5',
  90: '#868a91', 91: '#f07178', 92: '#7ecf8b', 93: '#f0c674', 94: '#6c9bf5', 95: '#caa6ff', 96: '#5ccfe6', 97: '#ffffff',
};

function ansiColor(code: number): string | undefined {
  return themeColor(code) || FALLBACK_COLORS[code];
}

export interface AnsiState { color?: string; bold?: boolean }

function xterm256(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
  if (n < 16) return ansiColor(n < 8 ? 30 + n : 90 + n - 8);
  if (n >= 232) { const g = 8 + (n - 232) * 10; return `rgb(${g},${g},${g})`; }
  const i = n - 16;
  const lv = (v: number) => (v === 0 ? 0 : 55 + v * 40);
  return `rgb(${lv(Math.floor(i / 36))},${lv(Math.floor(i / 6) % 6)},${lv(i % 6)})`;
}
export interface AnsiSegment { text: string; color?: string; bold?: boolean }

export function ansiToSegments(input: string, st: AnsiState): AnsiSegment[] {
  const text = input
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')                // strip OSC sequences (window title, hyperlinks)
    .replace(/\x1b\[[0-9;?]*[A-Za-ln-z]/g, '');                       // strip cursor/erase sequences
  const out: AnsiSegment[] = [];
  const re = /\x1b\[([0-9;]*)m/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), color: st.color, bold: st.bold });
    const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) { st.color = undefined; st.bold = false; }
      else if (c === 1) st.bold = true;
      else if (c === 22) st.bold = false;
      else if (c === 39) st.color = undefined;
      else if (ansiColor(c)) st.color = ansiColor(c);
      else if (c === 38 && codes[i + 1] === 2) { st.color = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`; i += 4; }
      else if (c === 38 && codes[i + 1] === 5) { st.color = xterm256(codes[i + 2]); i += 2; }
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ text: text.slice(last), color: st.color, bold: st.bold });
  return out;
}
