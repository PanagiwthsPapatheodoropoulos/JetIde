const WIN = process.platform === 'win32';

/**
 * Shell-quotes a single token for execution via shell: true.
 * Throws on control characters (CR, LF, NUL) or unescapable quotes on Windows.
 */
export function shq(a: string): string {
  if (/[\0\r\n]/.test(a)) throw new Error('Refusing to run: control character in path');
  if (WIN) {
    // cmd.exe: "" protects & | ^ < > ( ) ; %VAR% still expands
    if (a.includes('"')) throw new Error('Refusing to run: quote in path');
    if (/^[\w@+=:,./\\-]+$/.test(a)) return a;
    // close the quote around a caret-escaped % (same trick as spawnUtil); double trailing backslashes
    return `"${a.replace(/%/g, '"^%"').replace(/(\\+)$/, '$1$1')}"`;
  }
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}
