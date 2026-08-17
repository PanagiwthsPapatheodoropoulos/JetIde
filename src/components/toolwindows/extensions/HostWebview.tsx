import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getHostWebviewExt, openHostWebview, closeHostWebview, postToHostWebview } from '../../../utils/extHostClient';

/** The extension id that registered a webview provider for this view, or null (updates live). */
export function useHostWebviewExt(viewId: string): string | null {
  const [ext, setExt] = useState<string | null>(() => getHostWebviewExt(viewId));
  useEffect(() => {
    const on = () => setExt(getHostWebviewExt(viewId));
    on();
    window.addEventListener('jetide:ext-webview', on);
    return () => window.removeEventListener('jetide:ext-webview', on);
  }, [viewId]);
  return ext;
}

const THEME_CSS = `:root{--vscode-font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:"JetBrains Mono",Consolas,monospace;--vscode-editor-font-size:13px;--vscode-foreground:#ccc;--vscode-sideBar-background:#1e1f22;--vscode-editor-background:#1e1f22;--vscode-editor-foreground:#ccc;--vscode-focusBorder:#3574f0;--vscode-button-background:#3574f0;--vscode-button-foreground:#fff;--vscode-button-hoverBackground:#3065d0;--vscode-input-background:#2b2d30;--vscode-input-foreground:#ccc;--vscode-input-border:#3c3f41;--vscode-textLink-foreground:#548af7;--vscode-descriptionForeground:#888;--vscode-errorForeground:#f75464;--vscode-badge-background:#2e436e;--vscode-badge-foreground:#fff}html,body{background:#1e1f22;color:#ccc;color-scheme:dark;font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}`;

function buildSrcDoc(html: string, state: unknown): string {
  const init = JSON.stringify(state ?? null).replace(/</g, '\\u003c');            // </script> can never end the shim early
  const shim =
    `<base href="${location.origin}/"><style>${THEME_CSS}</style><script>(function(){var st=${init};if(st===null)st=undefined;var api=null;` +
    `window.acquireVsCodeApi=function(){if(api)return api;api={postMessage:function(m){parent.postMessage({__jetide:1,kind:'msg',message:m},'*')},` +
    `getState:function(){return st},setState:function(s){st=s;parent.postMessage({__jetide:1,kind:'state',state:s},'*');return s}};return api;};})();</script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + shim) : shim + html;   // function replacer: "$&" in html stays literal
}

export const HostWebview: React.FC<{ ext: string; viewId: string; title: string }> = ({ ext, viewId, title }) => {
  const ref = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string | null>(null);
  const stateKey = `vscode_state_${ext}:${viewId}`;

  useEffect(() => {
    setHtml(null);
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (!d || d.ext !== ext || d.viewId !== viewId) return;
      if (d.kind === 'html') setHtml(String(d.html));
      else if (d.kind === 'post') ref.current?.contentWindow?.postMessage(d.message, '*');
    };
    window.addEventListener('jetide:ext-webview', on);          // listen BEFORE asking, so the first html is never missed
    void openHostWebview(ext, viewId).catch(() => {});
    return () => { window.removeEventListener('jetide:ext-webview', on); void closeHostWebview(ext, viewId).catch(() => {}); };
  }, [ext, viewId]);

  const bucket = useRef({ t: 0, n: 0 });
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;      // only OUR iframe, never another window
      const d = e.data;
      if (!d || d.__jetide !== 1) return;
      if (d.kind === 'msg') {
        const now = Date.now();
        if (now - bucket.current.t > 1000) bucket.current = { t: now, n: 0 };
        if (++bucket.current.n > 200) return;                   // a runaway webview cannot flood the backend
        void postToHostWebview(ext, viewId, d.message).catch(() => {});
      } else if (d.kind === 'state') {
        try { const j = JSON.stringify(d.state ?? null); if (j.length <= 1_000_000) localStorage.setItem(stateKey, j); } catch {}
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [ext, viewId, stateKey]);

  const srcDoc = useMemo(() => {
    if (html === null) return null;
    let st: unknown = null;
    try { st = JSON.parse(localStorage.getItem(stateKey) || 'null'); } catch {}
    return buildSrcDoc(html, st);
  }, [html, stateKey]);

  if (srcDoc === null) return <div className="p-4 text-xs text-jb-textMuted animate-pulse">Starting {title}…</div>;
  return (
    <iframe
      ref={ref}
      title={title}
      srcDoc={srcDoc}
      className="w-full h-full border-none"
      sandbox="allow-scripts allow-forms allow-modals allow-popups"   // NO allow-same-origin: no cookies, no localStorage, no API access
      referrerPolicy="no-referrer"
    />
  );
};
