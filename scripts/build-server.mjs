import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';

const outDir = path.resolve('dist-server');
fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.resolve('server/index.ts')],
  outfile: path.join(outDir, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  banner: {
    js: `import { createRequire as _createRequire } from 'node:module'; const require = _createRequire(import.meta.url);`,
  },
});

console.log('✓ Server built successfully to dist-server/index.js');
