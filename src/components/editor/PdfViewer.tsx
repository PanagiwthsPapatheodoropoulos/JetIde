import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileText, RefreshCw, AlertCircle } from 'lucide-react';
import { postJson } from '../../utils/api';

interface PdfViewerProps {
  filePath?: string;
  srcUrl?: string;
  fileName: string;
  compact?: boolean;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({ filePath, srcUrl, fileName, compact = false }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [byteSize, setByteSize] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const endpoint = useMemo(
    () => srcUrl || (filePath ? `/api/fs/raw?path=${encodeURIComponent(filePath)}&t=${reloadTick}` : ''),
    [srcUrl, filePath, reloadTick],
  );

  useEffect(() => {
    if (!endpoint) {
      setError('No PDF source available');
      setLoading(false);
      return;
    }
    let active = true;
    let createdUrl: string | null = null;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);

    fetch(endpoint, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(res.status === 404 ? 'PDF file does not exist in this revision' : `Failed to load PDF (${res.status})`);
        }
        const buf = await res.arrayBuffer();
        const blob = new Blob([buf], { type: 'application/pdf' });
        if (!active) return;
        setByteSize(blob.size);
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        setLoading(false);
      })
      .catch((err) => {
        if (!active || err?.name === 'AbortError') return;
        setError(err?.message || 'Unable to render PDF preview');
        setLoading(false);
      });

    return () => {
      active = false;
      ctrl.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [endpoint, reloadTick]);

  const handleOpenExternal = () => {
    if (!filePath) return;
    postJson('/api/fs/open-external', { path: filePath }).catch(() => {});
  };

  const formattedSize = byteSize !== null
    ? byteSize >= 1024 * 1024
      ? `${(byteSize / (1024 * 1024)).toFixed(2)} MB`
      : `${Math.max(1, Math.round(byteSize / 1024))} KB`
    : null;

  return (
    <div className="flex flex-col h-full w-full bg-jb-bg select-none font-sans overflow-hidden">
      {!compact && (
        <div className="h-9 px-3.5 bg-jb-panel border-b border-jb-border flex items-center justify-between gap-3 shrink-0 text-[12px]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-jb-red/15 text-jb-red shrink-0">
              <FileText className="w-3.5 h-3.5" />
            </span>
            <span className="text-white font-medium truncate max-w-[260px]" title={filePath || fileName}>
              {fileName}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-jb-bg border border-jb-border text-[10px] font-mono uppercase tracking-wide text-jb-textDim shrink-0">
              PDF
            </span>
            {formattedSize && (
              <span className="text-[11px] font-mono tabular-nums text-jb-textDim shrink-0">
                {formattedSize}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setReloadTick((n) => n + 1)}
              className="jb-btn-ghost px-2 py-1 text-[11px] flex items-center gap-1.5"
              title="Reload PDF"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reload</span>
            </button>
            {filePath && (
              <button
                type="button"
                onClick={handleOpenExternal}
                className="jb-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1.5"
                title="Open in default PDF viewer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Externally</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex-1 w-full h-full relative bg-jb-bg overflow-hidden flex items-center justify-center">
        {loading ? (
          <div className="flex flex-col items-center gap-2 text-jb-textMuted text-[12px]">
            <RefreshCw className="w-4 h-4 animate-spin text-jb-blue" />
            <span>Loading PDF document…</span>
          </div>
        ) : error || !blobUrl ? (
          <div className="flex flex-col items-center gap-3 p-6 text-center max-w-sm">
            <div className="w-10 h-10 rounded-lg bg-jb-red/10 border border-jb-red/30 flex items-center justify-center text-jb-red">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="text-[13px] font-medium text-white">Could not preview PDF</div>
              <div className="text-[11.5px] text-jb-textDim">{error || 'Preview unavailable'}</div>
            </div>
            {filePath && (
              <button
                type="button"
                onClick={handleOpenExternal}
                className="jb-btn-primary px-3 py-1.5 text-[12px] flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open in Default Viewer</span>
              </button>
            )}
          </div>
        ) : (
          <iframe
            src={`${blobUrl}#toolbar=1&navpanes=0`}
            title={fileName}
            className="w-full h-full border-0 bg-white/95"
          />
        )}
      </div>
    </div>
  );
};
