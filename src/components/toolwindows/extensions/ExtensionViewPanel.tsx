import React, { useEffect, useRef, useState } from 'react';
import { RotateCw, X, ExternalLink, Puzzle } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { HostWebview, useHostWebviewExt } from './HostWebview';
import { activateForView } from '../../../utils/extHostClient';

export interface ExtensionViewInfo {
  id: string;
  containerId: string;
  title: string;
  icon?: string;
  extensionId: string;
  type: string;
  entryHtml?: string | null;
}

interface ExtensionViewPanelProps {
  view: ExtensionViewInfo;
  onClose?: () => void;
}

export const ExtensionViewPanel: React.FC<ExtensionViewPanelProps> = ({ view, onClose }) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [needsHost, setNeedsHost] = useState(false);
  const hostExt = useHostWebviewExt(view.id);
  // starts the extension (after the trust prompt) so it can register its webview provider
  useEffect(() => { if (!hostExt) void activateForView(view.id); }, [view.id, hostExt]);
  const { workspacePath, activeTab, openFile } = useIDE();
  // one key for save AND restore, derived from the trusted view info (never from the webview's own message)
  const stateKey = `vscode_state_${view.extensionId}:${view.id}`;

  const reload = () => {
    setLoading(true);
    setLoadError(null);
    if (iframeRef.current && view.entryHtml) {
      iframeRef.current.src = view.entryHtml + (view.entryHtml.includes('?') ? '&' : '?') + `_t=${Date.now()}`;
    }
  };

  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const data = e.data;
      if (!data) return;

      if (data.type === 'vscode-state-save') {
        try {
          const json = JSON.stringify(data.state ?? null);
          if (json.length <= 1_000_000) localStorage.setItem(stateKey, json);   // a webview can no longer fill localStorage or pick keys
        } catch {}
        return;
      }

      const payload = data.type === 'vscode-message' ? data.message : data;
      if (!payload) return;

      // Cline & friends talk gRPC to their Node "extension host", which JetIDE does not run
      if (payload.type === 'grpc_request' || payload.type === 'grpc_request_cancel') {
        setNeedsHost(true);
        return;
      }

      // Universal handling of standard VS Code webview messages
      if (payload.type === 'getWorkspaceFolders' || payload.command === 'getWorkspace') {
        const workspaceName = workspacePath ? workspacePath.split(/[\\/]/).pop() || 'workspace' : 'workspace';
        iframeRef.current?.contentWindow?.postMessage({
          type: 'workspaceFolders',
          workspaceFolders: workspacePath ? [{ uri: { fsPath: workspacePath }, name: workspaceName }] : [],
        }, '*');
      } else if (payload.type === 'getTheme' || payload.command === 'getTheme') {
        iframeRef.current?.contentWindow?.postMessage({
          type: 'theme',
          theme: 'dark',
          themeKind: 2,
        }, '*');
      } else if (payload.command === 'openFile' || payload.command === 'vscode.open' || payload.action === 'openFile') {
        const target = payload.filePath || payload.file || payload.path || payload.uri?.fsPath || payload.uri?.path;
        if (target && typeof target === 'string') {
          const name = target.split(/[\\/]/).pop() || target;
          openFile(target, name);
        }
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [view.id, stateKey, workspacePath, activeTab?.path, openFile]);

  const handleIframeLoad = () => {
    setLoading(false);
    try {
      const cw = iframeRef.current?.contentWindow;
      if (cw) {
        // Universal handshake event for extensions
        const workspaceName = workspacePath ? workspacePath.split(/[\\/]/).pop() || 'workspace' : 'workspace';
        let savedState = {};
        try { savedState = JSON.parse(localStorage.getItem(stateKey) || '{}'); } catch {}
        cw.postMessage({
          type: 'vscode-env',
          theme: 'dark',
          themeKind: 2,
          workspaceFolders: workspacePath ? [{ uri: { fsPath: workspacePath }, name: workspaceName }] : [],
          activeFile: activeTab?.path || null,
          initialState: savedState,
        }, '*');
        cw.postMessage({
          type: 'theme-changed',
          theme: 'dark',
          themeKind: 2,
        }, '*');
      }
    } catch {
      // Ignore cross-origin error if any
    }
  };

  return (
    <div className="flex flex-col h-full bg-jb-panel select-none overflow-hidden">
      {/* Header */}
      <div className="h-9 px-3 flex items-center justify-between border-b border-jb-border bg-jb-sidebar text-xs text-jb-text font-medium shrink-0">
        <div className="flex items-center gap-2 truncate">
          {view.icon ? (
            <img
              src={view.icon}
              alt=""
              className="w-4 h-4 object-contain shrink-0"
              style={{ filter: 'brightness(0) invert(0.85)' }}
              onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }}
            />
          ) : (
            <Puzzle className="w-4 h-4 text-jb-blue shrink-0" />
          )}
          <span className="truncate">{view.title}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={reload}
            title="Reload view"
            className="p-1 rounded text-jb-textMuted hover:text-white hover:bg-jb-hover transition-colors"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
          {onClose && (
            <button
              onClick={onClose}
              title="Close panel"
              className="p-1 rounded text-jb-textMuted hover:text-white hover:bg-jb-hover transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="relative flex-1 w-full h-full bg-jb-bg">
        {loading && !hostExt && (
          <div className="absolute inset-0 flex items-center justify-center bg-jb-bg z-10 text-jb-textMuted text-xs">
            <RotateCw className="w-4 h-4 animate-spin mr-2" />
            Loading {view.title}...
          </div>
        )}
        {needsHost && !hostExt && (
          <div className="absolute top-0 inset-x-0 z-20 bg-jb-amber/15 border-b border-jb-amber/40 text-jb-amber text-[11.5px] px-3 py-2 leading-snug">
            {view.title} needs the VS Code Extension Host (its agent runs in a privileged Node.js process that uses the vscode API).
            JetIDE only renders the extension&apos;s webview UI, so tasks, model calls and terminal commands cannot run here.
          </div>
        )}
        {hostExt ? (
          <HostWebview ext={hostExt} viewId={view.id} title={view.title} />
        ) : loadError ? (
          <div className="p-4 text-xs text-jb-red">
            Failed to load extension view: {loadError}
          </div>
        ) : view.entryHtml ? (
          <iframe
            ref={iframeRef}
            src={view.entryHtml}
            title={view.title}
            className="w-full h-full border-none"
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            onLoad={handleIframeLoad}
            onError={() => { setLoading(false); setLoadError('Unable to load iframe content'); }}
          />
        ) : (
          <div className="p-4 text-xs text-jb-textMuted">
            This extension ({view.extensionId}) contributed a view container ({view.title}), but no standalone HTML webview was found.
          </div>
        )}
      </div>
    </div>
  );
};
