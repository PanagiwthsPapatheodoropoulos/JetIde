interface Loc { path: string; name: string; line: number }
let stack: Loc[] = [];
let idx = -1;
let navigating = false;

/** Called for every cursor move and file open. Small moves update the current entry; real jumps push a new one. */
export function recordNav(path: string | undefined, name: string, line: number, threshold = 8): void {
  if (navigating || !path) return;
  const cur = stack[idx];
  if (cur && cur.path === path && Math.abs(cur.line - line) <= threshold) { stack[idx] = { ...cur, line }; return; }
  stack = stack.slice(0, idx + 1);
  stack.push({ path, name, line });
  if (stack.length > 100) stack.shift();
  idx = stack.length - 1;
}

export async function navigateHistory(dir: -1 | 1, open: (path: string, name: string) => Promise<void>): Promise<void> {
  const target = idx + dir;
  if (target < 0 || target >= stack.length) return;
  idx = target;
  const l = stack[target];
  navigating = true;
  try {
    await open(l.path, l.name);
    setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line: l.line, column: 1 } })), 80);
  } finally {
    setTimeout(() => { navigating = false; }, 400);
  }
}
