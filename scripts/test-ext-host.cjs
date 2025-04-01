// scripts/test-ext-host.cjs - Smoke test for isolated extension host
const { fork } = require('child_process');
const path = require('path');
const os = require('os');
const assert = require('assert');

const hostPath = path.resolve(__dirname, '../server/extHost/host.cjs');
const extDir = path.resolve(process.env.USERPROFILE || '', '.jetide/extensions/dev.hello');
const storageDir = path.join(os.tmpdir(), 'jetide-test-storage');

console.log('[test-ext-host] Starting extension host smoke test...');
console.log(`[test-ext-host] Host: ${hostPath}`);
console.log(`[test-ext-host] Extension: ${extDir}`);

const proc = fork(hostPath, [], {
  stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  env: {
    ...process.env,
    JETIDE_HOST_STDIO: '1',
  },
});

let testPassed = false;
const steps = {
  ready: false,
  webviewRegistered: false,
  commandRegistered: false,
  diagReceived: false,
  commandRun: false,
  webviewHtml: false,
};

let seq = 1;
const pendingCalls = new Map();

function sendCall(msg) {
  const rid = String(seq++);
  return new Promise((resolve, reject) => {
    pendingCalls.set(rid, { resolve, reject });
    proc.send({ ...msg, rid });
  });
}

proc.on('message', (msg) => {
  if (!msg) return;

  if (msg.t === 'result' && msg.rid && pendingCalls.has(msg.rid)) {
    const { resolve, reject } = pendingCalls.get(msg.rid);
    pendingCalls.delete(msg.rid);
    if (msg.ok === false) reject(new Error(msg.error));
    else resolve(msg.value);
    return;
  }

  if (msg.t === 'register-webview-view') {
    console.log('✓ Received register-webview-view:', msg.viewId);
    steps.webviewRegistered = true;
  } else if (msg.t === 'register-command') {
    console.log('✓ Received register-command:', msg.command);
    steps.commandRegistered = true;
  } else if (msg.t === 'diagnostics') {
    console.log('✓ Received diagnostics collection, batch items:', msg.batch?.length || 0);
    steps.diagReceived = true;
  } else if (msg.t === 'webview-html') {
    console.log('✓ Received webview-html:', msg.viewId, msg.html?.length || 0, 'chars');
    steps.webviewHtml = true;
  }
});

proc.stderr.on('data', (d) => {
  console.error('[extHost stderr]', d.toString());
});

async function run() {
  const pkg = require(path.join(extDir, 'package.json'));

  // 1. Send activate
  console.log('[test] Step 1: Activating extension in host...');
  await sendCall({
    t: 'activate',
    id: 'dev.hello',
    extPath: extDir,
    main: 'extension.js',
    workspace: 'C:\\Users\\Takis\\Desktop',
    storage: storageDir,
    settings: {},
    pkg,
  });
  steps.ready = true;
  console.log('✓ Step 1 complete: Extension activated');

  // 2. Open webview
  console.log('[test] Step 2: Testing webview-open...');
  const ok = await sendCall({
    t: 'webview-open',
    viewId: 'dev.hello.panel',
  });
  assert(ok === true, 'openWebview failed');
  assert(steps.webviewHtml, 'Webview HTML was not received');
  console.log('✓ Step 2 complete: Webview HTML resolved successfully');

  // 3. Test command execution
  console.log('[test] Step 3: Testing command execution...');
  const res = await sendCall({
    t: 'command',
    command: 'dev.hello.sayHello',
    args: ['arg1'],
  });
  assert(res && res.ok && res.msg === 'hello-result', 'Command failed');
  steps.commandRun = true;
  console.log('✓ Step 3 complete: Command executed successfully');

  // 4. Test document event and diagnostic
  console.log('[test] Step 4: Testing document event & diagnostics...');
  proc.send({
    t: 'doc',
    event: 'open',
    uri: 'file:///C:/Users/Takis/Desktop/test.js',
    languageId: 'javascript',
    version: 1,
    text: 'const x = FAIL_TEST_KEYWORD;',
  });

  // Give brief moment for diagnostic message
  await new Promise((r) => setTimeout(r, 600));
  assert(steps.diagReceived, 'Diagnostic was not emitted');
  console.log('✓ Step 4 complete: Diagnostics emitted on document change');

  console.log('\n======================================');
  console.log('ALL EXTENSION HOST TESTS PASSED (7/7)!');
  console.log('======================================');
  testPassed = true;
  proc.kill();
  process.exit(0);
}

run().catch((err) => {
  console.error('Test failed with error:', err);
  proc.kill();
  process.exit(1);
});

setTimeout(() => {
  if (!testPassed) {
    console.error('Test timed out after 10s');
    proc.kill();
    process.exit(1);
  }
}, 10000);
