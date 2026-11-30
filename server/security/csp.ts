/** One policy for: the Vite dev <meta>, the packaged backend's response header, and the build output. */
export function buildCsp(o: { dev?: boolean; header?: boolean } = {}): string {
  const parts = [
    "default-src 'self'",
    `script-src 'self'${o.dev ? " 'unsafe-inline'" : ''}`,       // dev only: the React-refresh preamble is inline
    "style-src 'self' 'unsafe-inline'",                          // Monaco injects styles
    "img-src 'self' data: blob: https:",                         // extension READMEs render remote images
    "font-src 'self' data:",
    "connect-src 'self' ws://127.0.0.1:* ws://localhost:* http://127.0.0.1:* http://localhost:* ipc: http://ipc.localhost",
    "worker-src 'self' blob:",
    "object-src 'self' blob:",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-src 'self' blob: data:",
  ];
  if (o.header) parts.push("frame-ancestors 'none'");            // not allowed in <meta>
  return parts.join('; ');
}
