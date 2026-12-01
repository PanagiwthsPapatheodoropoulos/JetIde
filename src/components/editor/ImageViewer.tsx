import React, { useState, useRef, useEffect } from 'react';
import { ZoomIn, ZoomOut, RotateCcw, Maximize2 } from 'lucide-react';

interface ImageViewerProps {
  filePath: string;
  fileName: string;
}

export const ImageViewer: React.FC<ImageViewerProps> = ({ filePath, fileName }) => {
  const [zoom, setZoom] = useState<number>(1);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  // Authenticated fetch (X-JetIDE-Token is added by the fetch watchdog) -> blob: URL.
  // /api/fs/raw no longer needs a token exemption, so <img src="/api/fs/raw"> would 401.
  useEffect(() => {
    setDimensions(null);
    setError(null);
    setBlobUrl(null);
    const ctrl = new AbortController();
    let made: string | null = null;
    fetch(`/api/fs/raw?path=${encodeURIComponent(filePath)}`, { signal: ctrl.signal, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const blob = await r.blob();
        if (ctrl.signal.aborted) return;
        made = URL.createObjectURL(blob);
        setBlobUrl(made);
      })
      .catch((e) => { if (e?.name !== 'AbortError') setError('Failed to load image preview'); });
    return () => { ctrl.abort(); if (made) URL.revokeObjectURL(made); };
  }, [filePath]);

  const handleZoomIn = () => setZoom((z) => Math.min(10, Math.round((z + 0.25) * 100) / 100));
  const handleZoomOut = () => setZoom((z) => Math.max(0.1, Math.round((z - 0.25) * 100) / 100));
  const handleResetZoom = () => setZoom(1);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    setDimensions({ width: img.naturalWidth, height: img.naturalHeight });
  };

  return (
    <div className="flex flex-col h-full w-full bg-jb-bg select-none font-sans overflow-hidden">
      {/* Toolbar */}
      <div className="h-8 px-3 bg-jb-panel/80 border-b border-jb-border flex items-center justify-between gap-3 shrink-0 text-[11.5px] text-jb-textDim">
        <div className="flex items-center gap-3">
          <span className="text-white font-medium truncate max-w-[200px]">{fileName}</span>
          {dimensions && (
            <span className="text-[11px] text-jb-textDim font-mono">
              {dimensions.width} × {dimensions.height} px
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={handleZoomOut}
            className="p-1 rounded hover:bg-jb-hover hover:text-white transition-colors"
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-mono w-12 text-center text-jb-text">
            {Math.round(zoom * 100)}%
          </span>
          <button
            onClick={handleZoomIn}
            className="p-1 rounded hover:bg-jb-hover hover:text-white transition-colors"
            title="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleResetZoom}
            className="p-1 rounded hover:bg-jb-hover hover:text-white transition-colors ml-1"
            title="Reset Zoom (100%)"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Image canvas with checkerboard background */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-6 bg-[rgb(var(--jb-canvas))] relative">
        <div
          className="relative max-w-full max-h-full flex items-center justify-center shadow-2xl rounded"
          style={{
            backgroundImage: `linear-gradient(45deg, rgb(var(--jb-surface)) 25%, transparent 25%), linear-gradient(-45deg, rgb(var(--jb-surface)) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgb(var(--jb-surface)) 75%), linear-gradient(-45deg, transparent 75%, rgb(var(--jb-surface)) 75%)`,
            backgroundSize: '16px 16px',
            backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
            backgroundColor: 'rgb(var(--jb-panel))',
          }}
        >
          {error ? (
            <div className="p-8 text-center text-jb-red text-[13px]">{error}</div>
          ) : blobUrl ? (
            <img
              ref={imgRef}
              src={blobUrl}
              alt={fileName}
              onLoad={handleImageLoad}
              onError={() => setError('Failed to load image preview')}
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: 'center center',
                transition: 'transform 100ms ease-out',
                maxWidth: '100%',
                maxHeight: '100%',
                display: 'block',
              }}
              className="object-contain"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
};
