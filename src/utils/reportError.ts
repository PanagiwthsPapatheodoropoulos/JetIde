export function reportRendererError(level: 'warn' | 'error', message: string, stack?: string): void {
  try {
    fetch('/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level, message, stack }),
    }).catch(() => {});
  } catch {}
}

/** Global error reporting listener */
export function installErrorReporting(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('error', (e) => {
    reportRendererError('error', e.message || 'Unknown error', e.error?.stack || `${e.filename}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason;
    const msg = typeof reason === 'string' ? reason : reason?.message || 'Unhandled Promise rejection';
    const stack = reason instanceof Error ? reason.stack : undefined;
    reportRendererError('error', msg, stack);
  });
}
