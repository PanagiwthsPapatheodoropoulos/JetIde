import * as fs from 'fs';
import * as path from 'path';
import type * as http from 'http';
import { ID_RE, ACTIVE_EXT, MIME, WEBVIEW_CSP, inside, extDir } from './common';

type SendFn = (payload: object, status?: number) => boolean;

function buildWebviewShim(extId: string): string {
  return `
<script>
(function() {
  var extId = '${encodeURIComponent(extId)}';
  var stateKey = 'vscode_state_' + extId;
  var state = {};
  var PO = (location.ancestorOrigins && location.ancestorOrigins.length && location.ancestorOrigins[0] !== 'null') ? location.ancestorOrigins[0] : '';
  var outbox = [];
  function sendParent(payload) {
    if (!PO) { outbox.push(payload); return; }
    window.parent.postMessage(payload, PO);
  }
  window.addEventListener('message', function(e) {
    if (e.source !== window.parent) return;
    if (!PO && e.origin && e.origin !== 'null') {
      PO = e.origin;
      while (outbox.length) {
        try { window.parent.postMessage(outbox.shift(), PO); } catch (err) {}
      }
    }
    if (e.data && e.data.type === 'vscode-env' && e.data.initialState) {
      state = e.data.initialState;
    }
  });
  var apiInstance = null;
  window.acquireVsCodeApi = function() {
    if (apiInstance) return apiInstance;
    apiInstance = {
      postMessage: function(msg) {
        sendParent({ type: 'vscode-message', extensionId: extId, message: msg });
      },
      getState: function() { return state; },
      setState: function(newState) {
        state = newState;
        try {
          sendParent({ type: 'vscode-state-save', extensionId: extId, stateKey: stateKey, state: state });
        } catch (e) {}
        return state;
      }
    };
    return apiInstance;
  };
})();
</script>
<style>
:root {
  --vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --vscode-font-size: 13px;
  --vscode-editor-font-family: "JetBrains Mono", Consolas, monospace;
  --vscode-editor-font-size: 13px;
  --vscode-foreground: #cccccc;
  --vscode-sideBar-background: #1e1f22;
  --vscode-sideBar-foreground: #cccccc;
  --vscode-editor-background: #1e1f22;
  --vscode-editor-foreground: #cccccc;
  --vscode-focusBorder: #3574f0;
  --vscode-contrastActiveBorder: #3574f0;
  --vscode-badge-background: #2e436e;
  --vscode-badge-foreground: #ffffff;
  --vscode-button-background: #3574f0;
  --vscode-button-foreground: #ffffff;
  --vscode-button-hoverBackground: #3065d0;
  --vscode-button-secondaryBackground: #393b40;
  --vscode-button-secondaryForeground: #dfe1e5;
  --vscode-input-background: #2b2d30;
  --vscode-input-foreground: #cccccc;
  --vscode-input-border: #3c3f41;
  --vscode-input-placeholderForeground: #777777;
  --vscode-dropdown-background: #2b2d30;
  --vscode-dropdown-foreground: #cccccc;
  --vscode-dropdown-border: #3c3f41;
  --vscode-scrollbarSlider-background: rgba(121, 121, 121, 0.25);
  --vscode-scrollbarSlider-hoverBackground: rgba(121, 121, 121, 0.4);
  --vscode-scrollbarSlider-activeBackground: rgba(121, 121, 121, 0.6);
  --vscode-textLink-foreground: #499c54;
  --vscode-textLink-activeForeground: #3574f0;
  --vscode-descriptionForeground: #888888;
  --vscode-errorForeground: #f75464;
}
html, body {
  background-color: #1e1f22 !important;
  color: #cccccc !important;
  color-scheme: dark;
}
</style>
`;
}

export function serveWebviewRequest(pathname: string, res: http.ServerResponse, send: SendFn): boolean {
  const rest = pathname.slice('/api/ext/webview/'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return send({ success: false, error: 'Invalid webview path' }, 400);
  const extId = decodeURIComponent(rest.substring(0, slash));
  const relPath = rest.substring(slash + 1).split('/').map(decodeURIComponent).join('/');
  if (!ID_RE.test(extId) || !relPath) return send({ success: false, error: 'Invalid webview path' }, 400);

  const dir = extDir(extId);
  const f = path.resolve(dir, relPath);
  if (!inside(dir, f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
    return send({ success: false, error: 'File not found' }, 404);
  }

  const ext = path.extname(f).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=3600');

  if (ext === '.html') {
    let content = fs.readFileSync(f, 'utf8');

    // Rewrite VS Code CDN and vscode-resource URIs to our dynamic webview endpoint
    content = content
      .replace(/https?:\/\/file\+\.vscode-resource\.vscode-cdn\.net\//g, `/api/ext/webview/${encodeURIComponent(extId)}/`)
      .replace(/vscode-resource:\/\//g, `/api/ext/webview/${encodeURIComponent(extId)}/`)
      .replace(/vscode-webview:\/\//g, `/api/ext/webview/${encodeURIComponent(extId)}/`);

    const shim = buildWebviewShim(extId);
    if (content.includes('</head>')) {
      content = content.replace('</head>', `${shim}</head>`);
    } else {
      content = shim + content;
    }

    const buf = Buffer.from(content, 'utf8');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', WEBVIEW_CSP);
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.writeHead(200, { 'Content-Length': buf.length });
    res.end(buf);
    return true;
  }

  res.setHeader('Content-Type', type);
  res.setHeader('Content-Security-Policy', WEBVIEW_CSP);
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.writeHead(200, { 'Content-Length': fs.statSync(f).size });
  fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  return true;
}

export function serveExtFileRequest(q: URLSearchParams, res: http.ServerResponse, send: SendFn): boolean {
  const ext = q.get('ext') || '', p = q.get('p') || '';
  if (!ID_RE.test(ext)) return send({ success: false }, 400);
  const dir = extDir(ext), f = path.resolve(dir, p);
  if (!inside(dir, f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send({ success: false }, 404);
  const fext = path.extname(f).toLowerCase();
  const type = MIME[fext];
  if (!type || ACTIVE_EXT.has(fext)) return send({ success: false }, 415);
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (path.extname(f).toLowerCase() === '.svg') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  } else {
    res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; frame-ancestors 'self'");
  }
  res.writeHead(200, { 'Content-Length': fs.statSync(f).size });
  fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);                              // no whole-file readFileSync per icon
  return true;
}
