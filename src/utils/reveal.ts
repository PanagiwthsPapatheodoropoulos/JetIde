export function revealInFileManager(filePath: string): void {
  if (!filePath) return;
  fetch('/api/fs/reveal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath }),
  }).catch(() => {});
}

export function getRevealLabel(platform?: string): string {
  const p = platform || (typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent) ? 'darwin' : typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent) ? 'win32' : 'linux');
  return p === 'darwin'
    ? 'Reveal in Finder'
    : p === 'win32'
    ? 'Show in Explorer'
    : 'Show in File Manager';
}
