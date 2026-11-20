import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { handleExtRequest } from '../server/extensions/extensions';

const hasExt = fs.existsSync(path.join(os.homedir(), '.jetide', 'extensions', 'saoudrizwan.claude-dev', 'webview-ui', 'build', 'index.html'));

describe('Dynamic Universal Extension Webview & Icon System', () => {
  it.skipIf(!hasExt)('serves extension webview with injected VS Code shim and theme CSS', async () => {
    let capturedBody = '';
    let capturedHeaders: Record<string, any> = {};
    let capturedStatus = 0;

    const mockRes: any = {
      setHeader(k: string, v: any) {
        capturedHeaders[k.toLowerCase()] = v;
      },
      writeHead(status: number, headers?: any) {
        capturedStatus = status;
        if (headers) {
          for (const [k, v] of Object.entries(headers)) {
            capturedHeaders[k.toLowerCase()] = v;
          }
        }
      },
      end(chunk?: any) {
        if (chunk) capturedBody += chunk.toString('utf8');
      },
      destroy() {},
    };

    // Test requesting webview HTML
    const url = new URL('http://localhost:3000/api/ext/webview/saoudrizwan.claude-dev/webview-ui/build/index.html');
    const handled = await handleExtRequest(url.pathname, url, async () => ({}), mockRes);

    expect(handled).toBe(true);
    expect(capturedStatus).toBe(200);
    expect(capturedHeaders['content-type']).toContain('text/html');

    // Verify injected VS Code API shim
    expect(capturedBody).toContain('window.acquireVsCodeApi');
    expect(capturedBody).toContain('vscode_state_');
    expect(capturedBody).toContain('postMessage');

    // Verify injected VS Code CSS theme variables
    expect(capturedBody).toContain('--vscode-sideBar-background');
    expect(capturedBody).toContain('--vscode-foreground');
    expect(capturedBody).toContain('--vscode-button-background');
    expect(capturedBody).toContain('color-scheme: dark');
  });

  it('rejects invalid or traversal webview requests safely', async () => {
    let capturedStatus = 0;
    const mockRes: any = {
      setHeader() {},
      writeHead(status: number) { capturedStatus = status; },
      end() {},
      destroy() {},
    };

    const url = new URL('http://localhost:3000/api/ext/webview/%2E%2E%2Fevil/index.html');
    const handled = await handleExtRequest(url.pathname, url, async () => ({}), mockRes);
    expect(handled).toBe(true);
    expect(capturedStatus).toBe(400);
  });
});
