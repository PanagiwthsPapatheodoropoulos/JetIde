import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileImage, FileText, FileArchive, RefreshCw } from 'lucide-react';
import { PdfViewer } from '../PdfViewer';
import { IMAGE_EXT, PDF_EXT } from '../../../context/ide/helpers';
import { postJson } from '../../../utils/api';

interface BinaryDiffPreviewProps {
  activeFile: string;
  fileName: string;
  gitRoot: string;
  localFullPath: string;
  refName: string;
  rightRef?: string;
  existsInHead: boolean;
  rightExists: boolean;
  headBytes?: number;
  localBytes?: number;
  isLoading: boolean;
  onJumpToSource: () => void;
}

const fmtBytes = (n?: number) => {
  if (n === undefined || n === null) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
};

const AuthImagePreview: React.FC<{ url: string; alt: string }> = ({ url, alt }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    const ctrl = new AbortController();
    setDims(null);
    setErr(null);
    setBlobUrl(null);

    fetch(url, { signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const blob = await r.blob();
        if (!active) return;
        objUrl = URL.createObjectURL(blob);
        setBlobUrl(objUrl);
      })
      .catch((e) => {
        if (!active || e?.name === 'AbortError') return;
        setErr('Unable to load image');
      });

    return () => {
      active = false;
      ctrl.abort();
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [url]);

  if (err) return <div className="text-[12px] text-jb-red">{err}</div>;
  if (!blobUrl) {
    return (
      <div className="flex items-center gap-2 text-[12px] text-jb-textMuted">
        <RefreshCw className="w-3.5 h-3.5 animate-spin text-jb-blue" />
        <span>Loading image…</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2 max-w-full max-h-full p-4">
      <div
        className="rounded-md border border-jb-border shadow-xl overflow-hidden flex items-center justify-center max-w-full max-h-[calc(100%-24px)]"
        style={{
          backgroundImage:
            'linear-gradient(45deg, rgba(255,255,255,0.04) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.04) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.04) 75%), linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.04) 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
        }}
      >
        <img
          src={blobUrl}
          alt={alt}
          onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          className="max-w-full max-h-[58vh] object-contain block"
        />
      </div>
      {dims && (
        <span className="text-[11px] font-mono tabular-nums text-jb-textDim">
          {dims.w} × {dims.h} px
        </span>
      )}
    </div>
  );
};

export const BinaryDiffPreview: React.FC<BinaryDiffPreviewProps> = ({
  activeFile,
  fileName,
  gitRoot,
  localFullPath,
  refName,
  rightRef,
  existsInHead,
  rightExists,
  headBytes,
  localBytes,
  isLoading,
  onJumpToSource,
}) => {
  const isPdf = PDF_EXT.test(fileName) || PDF_EXT.test(activeFile);
  const isImage = IMAGE_EXT.test(fileName) || IMAGE_EXT.test(activeFile);
  const leftUrl = useMemo(
    () => `/api/git/raw-at-head?path=${encodeURIComponent(gitRoot)}&file=${encodeURIComponent(activeFile)}&ref=${encodeURIComponent(refName)}`,
    [gitRoot, activeFile, refName],
  );
  const rightUrl = useMemo(
    () => rightRef
      ? `/api/git/raw-at-head?path=${encodeURIComponent(gitRoot)}&file=${encodeURIComponent(activeFile)}&ref=${encodeURIComponent(rightRef)}`
      : `/api/fs/raw?path=${encodeURIComponent(localFullPath)}`,
    [gitRoot, activeFile, rightRef, localFullPath],
  );

  const renderEmptyPane = (title: string, subtitle: string) => (
    <div className="flex flex-col items-center justify-center gap-2 text-center p-6 text-jb-textDim">
      {isPdf ? (
        <FileText className="w-8 h-8 opacity-40" />
      ) : isImage ? (
        <FileImage className="w-8 h-8 opacity-40" />
      ) : (
        <FileArchive className="w-8 h-8 opacity-40" />
      )}
      <div className="text-[12.5px] font-medium text-jb-textMuted">{title}</div>
      <div className="text-[11px] text-jb-textDim">{subtitle}</div>
    </div>
  );

  const renderPaneContent = (exists: boolean, url: string, bytes?: number, missingTitle?: string, missingSub?: string) => {
    if (!exists) return renderEmptyPane(missingTitle || 'Not present', missingSub || 'File does not exist in this version');
    if (isPdf) return <PdfViewer srcUrl={url} fileName={fileName} filePath={!rightRef ? localFullPath : undefined} compact />;
    if (isImage) return <AuthImagePreview url={url} alt={fileName} />;
    return renderEmptyPane('Binary file preview unavailable', bytes ? `File size: ${fmtBytes(bytes)}` : 'Non-text binary content');
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-jb-bg">
      {/* Subheader bar */}
      <div className="h-8 bg-jb-bar border-b border-jb-border px-4 flex items-center justify-between text-[11px] text-jb-textDim shrink-0">
        <div className="w-1/2 flex items-center gap-2 min-w-0 pr-3">
          <span className="text-jb-amber font-mono font-semibold shrink-0">{refName}</span>
          <span className="truncate">
            {existsInHead ? `Revision (${fmtBytes(headBytes) || 'binary'})` : '(Did not exist)'}
          </span>
        </div>
        <div className="w-1/2 flex items-center justify-between gap-2 pl-4 border-l border-jb-border min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-jb-green font-mono font-semibold shrink-0">
              {rightRef ? rightRef.slice(0, 8) : 'Working Copy'}
            </span>
            <span className="truncate">
              {rightExists ? (rightRef ? `Revision (${fmtBytes(localBytes)})` : `Local file (${fmtBytes(localBytes)})`) : '(Deleted)'}
            </span>
          </div>
          {rightExists && !rightRef && (isPdf || isImage) && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onJumpToSource}
                className="jb-btn-secondary px-2 py-0.5 text-[11px]"
              >
                Open in Tab
              </button>
              <button
                type="button"
                onClick={() => { postJson('/api/fs/open-external', { path: localFullPath }).catch(() => {}); }}
                className="jb-btn-ghost px-2 py-0.5 text-[11px] flex items-center gap-1"
                title="Open in default external viewer"
              >
                <ExternalLink className="w-3 h-3" />
                <span>External</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="flex-1 flex items-center justify-center text-jb-textMuted text-[12px]">
          Loading binary comparison…
        </div>
      ) : (
        <div className="flex-1 grid grid-cols-2 divide-x divide-jb-border overflow-hidden">
          <div className="flex items-center justify-center overflow-hidden bg-jb-bg h-full">
            {renderPaneContent(
              existsInHead,
              leftUrl,
              headBytes,
              'Added file',
              `Did not exist in ${refName}`,
            )}
          </div>
          <div className="flex items-center justify-center overflow-hidden bg-jb-bg h-full">
            {renderPaneContent(
              rightExists,
              rightUrl,
              localBytes,
              'Deleted file',
              rightRef ? `Removed in ${rightRef.slice(0, 8)}` : 'Removed from working tree',
            )}
          </div>
        </div>
      )}
    </div>
  );
};
