/**
 * Exponential backoff with jitter for retrying failed connections/requests.
 */
export function backoff(attempt: number, baseMs = 500, maxMs = 15000): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(1.5, attempt));
  const jitter = exp * (0.8 + Math.random() * 0.4);
  return Math.min(maxMs, Math.floor(jitter));
}

/**
 * Returns a promise that resolves when the document becomes visible.
 * If the document is already visible, it resolves immediately.
 */
export function whenVisible(): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const handler = () => {
      if (document.visibilityState === 'visible') {
        document.removeEventListener('visibilitychange', handler);
        resolve();
      }
    };
    document.addEventListener('visibilitychange', handler);
  });
}
