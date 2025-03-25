import { defineConfig, createLogger } from 'vite';
import react from '@vitejs/plugin-react';
import { SESSION_TOKEN } from './server/security/auth';
import { buildCsp } from './server/security/csp';
import { cspPlugin } from './vite-plugin-csp';

// dev: token + CSP. build: CSP only (handled by cspPlugin). The packaged backend injects a FRESH token when it serves index.html;
// the old plugin baked the build-time token into dist/ (stale after 12 h, and shipped inside the installer).
const htmlPlugin = () => ({
  name: 'jetide-html',
  transformIndexHtml(html: string, ctx: { server?: unknown }) {
    const dev = !!ctx.server;
    if (!dev) return html;
    const tags = `<meta http-equiv="Content-Security-Policy" content="${buildCsp({ dev })}">\n` +
      `<meta name="jetide-token" content="${SESSION_TOKEN}">\n`;
    return html.replace('<head>', `<head>\n${tags}`);
  },
});

// a terminal that unmounts while its socket is still connecting is a normal "socket hang up": not worth a red stack trace
const logger = createLogger();
const baseError = logger.error;
logger.error = (msg, opts) => {
  const code = (opts?.error as any)?.code;
  if (/ws proxy (socket )?error/.test(msg) && (/socket hang up|ECONNRESET|EPIPE/.test(msg) || ['ECONNRESET', 'EPIPE'].includes(code))) return;
  baseError(msg, opts);
};

const BACKEND = `127.0.0.1:${process.env.JETIDE_PORT || 5174}`;

// A reset socket on a proxied WebSocket must never take the whole dev server down.
process.on('uncaughtException', (e: any) => {
  if (e && ['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ERR_STREAM_WRITE_AFTER_END'].includes(e.code)) return;
  console.error('[vite] uncaughtException', e);
});

export default defineConfig({
  base: './',
  customLogger: logger,
  plugins: [react(), cspPlugin(), htmlPlugin()],
  server: {
    port: Number(process.env.JETIDE_WEB_PORT) || 5173,
    strictPort: true,
    hmr: { overlay: false },   // a transient syntax error while typing shouldn't cover the whole IDE
    host: 'localhost',                      // was `true` (all interfaces)
    cors: false,                            // the dev index.html embeds the session token
    proxy: {
      '/api': {
        target: `http://${BACKEND}`,
        configure: (proxy) => {
          // backend down => answer 502 (the client watchdog treats it as "backend offline" and auto-recovers)
          proxy.on('error', (_err, _req, res: any) => {
            try {
              if (res && !res.headersSent && typeof res.writeHead === 'function') {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end('{"success":false,"error":"backend offline"}');
              }
            } catch {}
          });
        },
      },
      '/ws': {
        target: `ws://${BACKEND}`,
        ws: true,
        configure: (proxy) => {
          proxy.on('error', () => {});
          proxy.on('proxyReqWs', (_req, _clientReq, socket: any) => socket.on('error', () => {}));
          proxy.on('open', (socket: any) => socket.on('error', () => {}));
          proxy.on('close', (_res, socket: any) => socket?.on?.('error', () => {}));
        },
      },
    },
    watch: { ignored: ['**/dist/**', '**/src-tauri/**', '**/.git/**', '**/node_modules/**', '**/server/**'] },
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: {
          monaco: ['monaco-editor'],
          xterm: ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-search', '@xterm/addon-webgl'],
          react: ['react', 'react-dom'],
          icons: ['lucide-react'],
        },
      },
    },
  },
  optimizeDeps: {
    include: ['monaco-editor', '@monaco-editor/react', '@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-search', '@xterm/addon-webgl', 'lucide-react'],
  },
});