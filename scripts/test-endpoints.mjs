import { spawn, execSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';

const PORT = 5179;
const TOKEN = 'testsessiontoken12345678901234567890123456789012';
const WS = path.resolve('.');

const testTmpDir = path.join(WS, '.jetide-test-temp');
if (!fs.existsSync(testTmpDir)) fs.mkdirSync(testTmpDir, { recursive: true });

// 1. Create a real SQLite test database
const testDbFile = path.join(testTmpDir, 'test.db');
try { if (fs.existsSync(testDbFile)) fs.unlinkSync(testDbFile); } catch {}
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(testDbFile);
db.exec(`
  CREATE TABLE authors (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE TABLE books (
    id INTEGER PRIMARY KEY,
    author_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    FOREIGN KEY (author_id) REFERENCES authors(id)
  );
`);
db.close();

// 2. Create and compile a real Java class for CFR decompiler testing
const javaSrcFile = path.join(testTmpDir, 'Calculator.java');
fs.writeFileSync(javaSrcFile, `
public class Calculator {
    public int add(int a, int b) {
        return a + b;
    }
}
`, 'utf8');
try {
  execSync(`javac -d "${testTmpDir}" "${javaSrcFile}"`, { stdio: 'ignore' });
} catch (e) {
  console.warn('javac compilation warning:', e.message);
}
const testClassFile = path.join(testTmpDir, 'Calculator.class');

console.log('--- Starting JetIDE Backend on port', PORT, '---');
const proc = spawn('node', ['dist-server/index.js'], {
  cwd: WS,
  env: {
    ...process.env,
    JETIDE_PORT: String(PORT),
    JETIDE_TOKEN: TOKEN,
    JETIDE_SERVE_UI: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

proc.stdout.on('data', (d) => process.stdout.write(`[server stdout] ${d}`));
proc.stderr.on('data', (d) => process.stderr.write(`[server stderr] ${d}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReady() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, {
        headers: { 'x-jetide-token': TOKEN },
      });
      if (res.status === 200) {
        console.log('✓ Server is ready on port', PORT);
        return true;
      }
    } catch {}
    await sleep(250);
  }
  throw new Error('Server timed out starting up');
}

async function request(path, opts = {}) {
  const url = `http://127.0.0.1:${PORT}${path}`;
  const res = await fetch(url, {
    ...opts,
    headers: {
      'x-jetide-token': TOKEN,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text, json };
}

async function runTests() {
  await waitReady();
  const summary = [];

  // TEST 1: AI Config Discovery
  console.log('\n================ TEST 1: GET /api/ai/config (Auto-Detection) ================');
  const cfg1 = await request(`/api/ai/config?workspace=${encodeURIComponent(WS)}`);
  console.log('Status:', cfg1.status);
  console.log('Detected Keys in env:', cfg1.json?.foundKeys);
  console.log('Active BaseUrl:', cfg1.json?.baseUrl);
  console.log('Active Model:', cfg1.json?.model);
  console.log('Completion Model:', cfg1.json?.completionModel);
  console.log('Key Source:', cfg1.json?.keySource);
  summary.push({ name: 'GET /api/ai/config', status: cfg1.status === 200 ? 'PASS' : 'FAIL', details: `${cfg1.json?.model} (${cfg1.json?.keySource})` });

  // TEST 2: Inline Ghost Completion (Gemini / Free tier)
  console.log('\n================ TEST 2: POST /api/ai/complete (Inline Ghost Completion) ================');
  const comp = await request('/api/ai/complete', {
    method: 'POST',
    body: JSON.stringify({
      prefix: 'function multiply(a, b) {\n  return ',
      suffix: ';\n}',
      language: 'javascript',
      workspace: WS,
    }),
  });
  console.log('Status:', comp.status);
  console.log('Generated Inline Completion:', JSON.stringify(comp.json?.text || comp.text));
  summary.push({ name: 'POST /api/ai/complete (Inline)', status: comp.status === 200 && !!comp.json?.text ? 'PASS' : 'FAIL', details: comp.json?.text });

  // TEST 3: Streaming AI Chat (Gemini)
  console.log('\n================ TEST 3: POST /api/ai/chat (Streaming Chat) ================');
  const chat1 = await request('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify({
      workspace: WS,
      messages: [{ role: 'user', content: 'Say "JetIDE is online" in 4 words.' }],
      useIndex: false,
    }),
  });
  console.log('Status:', chat1.status);
  console.log('Chat response stream length:', chat1.text.length, 'bytes');
  console.log('Chat sample:', chat1.text.slice(0, 150).replace(/\n/g, ' '));
  summary.push({ name: 'POST /api/ai/chat (Streaming Gemini)', status: chat1.status === 200 && chat1.text.includes('data:') ? 'PASS' : 'FAIL', details: `${chat1.text.length} bytes streamed` });

  // TEST 4: Switch Preset to Groq
  console.log('\n================ TEST 4: POST /api/ai/config (Switch to Groq) ================');
  const saveGroq = await request('/api/ai/config', {
    method: 'POST',
    body: JSON.stringify({
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-120b',
      completionModel: 'openai/gpt-oss-20b',
      workspace: WS,
    }),
  });
  console.log('Status:', saveGroq.status);
  console.log('Groq Config Active Model:', saveGroq.json?.model);
  console.log('Groq Config BaseUrl:', saveGroq.json?.baseUrl);
  summary.push({ name: 'POST /api/ai/config (Switch Groq)', status: saveGroq.status === 200 ? 'PASS' : 'FAIL', details: saveGroq.json?.model });

  // TEST 5: Streaming AI Chat with Groq (Fast LPU)
  console.log('\n================ TEST 5: POST /api/ai/chat (Groq Streaming Chat) ================');
  const chatGroq = await request('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify({
      workspace: WS,
      messages: [{ role: 'user', content: 'Say "Groq is working" in 3 words.' }],
      useIndex: false,
    }),
  });
  console.log('Status:', chatGroq.status);
  console.log('Groq stream length:', chatGroq.text.length, 'bytes');
  console.log('Groq sample:', chatGroq.text.slice(0, 150).replace(/\n/g, ' '));
  summary.push({ name: 'POST /api/ai/chat (Groq LPU)', status: chatGroq.status === 200 && chatGroq.text.includes('data:') ? 'PASS' : 'FAIL', details: `${chatGroq.text.length} bytes streamed` });

  // TEST 6: Gradle / Maven Projects Scanner
  console.log('\n================ TEST 6: GET /api/dev/build/projects (Gradle/Maven Scanner) ================');
  const buildProjects = await request(`/api/dev/build/projects?path=${encodeURIComponent(WS)}`);
  console.log('Status:', buildProjects.status);
  console.log('Projects detected:', {
    gradle: buildProjects.json?.gradle?.length ?? 0,
    maven: buildProjects.json?.maven?.length ?? 0,
    cargo: buildProjects.json?.cargo?.length ?? 0,
    go: buildProjects.json?.go?.length ?? 0,
  });
  summary.push({ name: 'GET /api/dev/build/projects', status: buildProjects.status === 200 ? 'PASS' : 'FAIL', details: `Scan completed in ${WS}` });

  // TEST 7: Spring Endpoints Scanner
  console.log('\n================ TEST 7: GET /api/dev/spring/endpoints ================');
  const spring = await request(`/api/dev/spring/endpoints?path=${encodeURIComponent(WS)}`);
  console.log('Status:', spring.status);
  console.log('Spring Endpoints detected:', spring.json?.endpoints?.length ?? 0);
  summary.push({ name: 'GET /api/dev/spring/endpoints', status: spring.status === 200 ? 'PASS' : 'FAIL', details: `Endpoints found: ${spring.json?.endpoints?.length ?? 0}` });

  // TEST 8: Java CFR Decompiler Endpoint
  console.log('\n================ TEST 8: GET /api/java/decompile (CFR Decompiler) ================');
  const decompileClass = await request(`/api/java/decompile?path=${encodeURIComponent(testClassFile)}&workspace=${encodeURIComponent(WS)}`);
  console.log('Class decompile status:', decompileClass.status);
  console.log('Decompile response:', decompileClass.json);
  let decompiledContent = '';
  if (decompileClass.json?.filePath && fs.existsSync(decompileClass.json.filePath)) {
    decompiledContent = fs.readFileSync(decompileClass.json.filePath, 'utf8').trim();
    console.log('Decompiled preview:\n', decompiledContent.slice(0, 200));
  }
  summary.push({
    name: 'GET /api/java/decompile (CFR)',
    status: decompileClass.status === 200 && !!decompileClass.json?.filePath ? 'PASS' : 'FAIL',
    details: decompileClass.json?.name,
  });

  // TEST 9: Database Primary & Foreign Keys Extractor
  console.log('\n================ TEST 9: POST /api/dev/db/keys ================');
  const dbKeys = await request('/api/dev/db/keys', {
    method: 'POST',
    body: JSON.stringify({
      engine: 'sqlite',
      table: 'books',
      target: testDbFile,
    }),
  });
  console.log('Status:', dbKeys.status);
  console.log('Extracted Primary Keys:', dbKeys.json?.pk);
  console.log('Extracted Foreign Keys:', dbKeys.json?.fks);
  summary.push({
    name: 'POST /api/dev/db/keys (PK & FK)',
    status: dbKeys.status === 200 && dbKeys.json?.pk?.includes('id') && dbKeys.json?.fks?.[0]?.refTable === 'authors' ? 'PASS' : 'FAIL',
    details: `PK: [${dbKeys.json?.pk?.join(', ')}], FK -> ${dbKeys.json?.fks?.[0]?.refTable}(${dbKeys.json?.fks?.[0]?.refCol})`,
  });

  // TEST 10: Safe Move Refactoring Engine
  console.log('\n================ TEST 10: POST /api/fs/move-refactor ================');
  const refactorTestDir = path.join(testTmpDir, 'refactor-test');
  const srcCompDir = path.join(refactorTestDir, 'components');
  const destUiDir = path.join(refactorTestDir, 'ui');
  fs.mkdirSync(srcCompDir, { recursive: true });
  fs.mkdirSync(destUiDir, { recursive: true });

  const btnFile = path.join(srcCompDir, 'Button.tsx');
  fs.writeFileSync(btnFile, `export const Button = () => 'button';\n`, 'utf8');

  const consumerFile = path.join(refactorTestDir, 'App.tsx');
  fs.writeFileSync(consumerFile, `import { Button } from './components/Button';\nconsole.log(Button);\n`, 'utf8');

  const moveRes = await request('/api/fs/move-refactor', {
    method: 'POST',
    body: JSON.stringify({
      srcPath: btnFile,
      destDir: destUiDir,
      workspace: refactorTestDir,
      updateImports: true,
      updatePackages: true,
    }),
  });
  console.log('Move Refactor Status:', moveRes.status);
  console.log('Move Response:', moveRes.json);

  const updatedConsumer = fs.existsSync(consumerFile) ? fs.readFileSync(consumerFile, 'utf8') : '';
  const isImportUpdated = updatedConsumer.includes('./ui/Button');
  const isFileMoved = fs.existsSync(path.join(destUiDir, 'Button.tsx')) && !fs.existsSync(btnFile);
  console.log('Updated consumer content:\n', updatedConsumer.trim());

  summary.push({
    name: 'POST /api/fs/move-refactor (Safe Move Refactor)',
    status: moveRes.status === 200 && isFileMoved && isImportUpdated ? 'PASS' : 'FAIL',
    details: `Moved -> ${moveRes.json?.newPath?.split(/[\\/]/).slice(-2).join('/')}, consumer import updated to './ui/Button'`,
  });

  console.log('\n================================================');
  console.log('               TEST RESULTS SUMMARY             ');
  console.log('================================================');
  for (const s of summary) {
    const icon = s.status === 'PASS' ? '✓' : '✗';
    console.log(`${icon} [${s.status}] ${s.name}${s.details ? ` -> ${s.details}` : ''}`);
  }
  if (summary.some((s) => s.status !== 'PASS')) process.exitCode = 1;
}

runTests()
  .catch((e) => {
    console.error('Test execution failed:', e);
    process.exitCode = 1;
  })
  .finally(() => {
    console.log('\n--- Shutting down test backend ---');
    proc.kill('SIGTERM');
    setTimeout(() => {
      try { fs.rmSync(testTmpDir, { recursive: true, force: true }); } catch {}
      process.exit(process.exitCode ?? 0);
    }, 500);
  });
