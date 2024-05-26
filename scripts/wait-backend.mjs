// Starts Vite only after the backend answers, so the dev proxy never shows 502 / "backend offline" at startup.
import http from 'node:http';

const port = Number(process.env.JETIDE_PORT) || 5174;
const deadline = Date.now() + (Number(process.env.JETIDE_WAIT_MS) || 60_000);

const ping = () => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1500 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});

let delay = 150;
while (Date.now() < deadline) {
  if (await ping()) process.exit(0);
  await new Promise((r) => setTimeout(r, delay));
  delay = Math.min(delay * 1.5, 1000);
}
console.error(`[jetide] backend did not answer on :${port} in time - starting the web UI anyway (it reconnects automatically)`);
process.exit(0);
