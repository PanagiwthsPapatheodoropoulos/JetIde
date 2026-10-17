import React from 'react';
import { getFileIcon } from '../../icons/FileIcons';
import { GrepMatch, HtmlLine } from './LineRenderers';

interface FindPreviewPaneProps {
  selectedMatch: GrepMatch | null;
  workspacePath: string;
  previewLoading: boolean;
  previewContent: string;
  previewColors: { key: string; from: number; lines: string[] } | null;
  colorKey: string;
  matcher: RegExp | null;
  previewBefore: number;
  previewAfter: number;
  activeLineRef: React.RefObject<HTMLDivElement>;
  previewContainerRef: React.RefObject<HTMLDivElement>;
}

export const FindPreviewPane: React.FC<FindPreviewPaneProps> = ({
  selectedMatch,
  workspacePath,
  previewLoading,
  previewContent,
  previewColors,
  colorKey,
  matcher,
  previewBefore,
  previewAfter,
  activeLineRef,
  previewContainerRef,
}) => {
  const renderPreview = () => {
    if (!selectedMatch) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-jb-textDim text-[12.5px] select-none">
          <span>Select a search result to preview code</span>
        </div>
      );
    }

    if (previewLoading && !previewContent) {
      return (
        <div className="flex items-center justify-center h-full text-jb-textDim text-[12.5px] animate-pulse select-none">
          Loading file preview...
        </div>
      );
    }

    const allLines = previewContent ? previewContent.split('\n') : [selectedMatch.lineContent || selectedMatch.content || ''];
    const targetLine = selectedMatch.line;
    const startLine = Math.max(1, targetLine - previewBefore);
    const endLine = Math.min(allLines.length, targetLine + previewAfter);
    const colors = previewColors && previewColors.key === colorKey ? previewColors : null;

    const lines: React.ReactNode[] = [];

    if (startLine > 1) {
      lines.push(
        <div key="above" className="text-jb-textDim/40 text-[10.5px] italic pl-14 py-0.5 select-none font-mono">
          ... {startLine - 1} lines above
        </div>
      );
    }

    for (let l = startLine; l <= endLine; l++) {
      const isTarget = l === targetLine;
      const text = allLines[l - 1] ?? '';
      lines.push(
        <div
          key={l}
          ref={isTarget ? activeLineRef : undefined}
          className={`flex items-start text-[12px] font-mono leading-5 ${
            isTarget
              ? 'bg-[#253852]/75 border-l-2 border-jb-blue text-white'
              : 'text-jb-text/85 hover:bg-white/5 border-l-2 border-transparent'
          }`}
        >
          <span className={`w-12 shrink-0 text-right pr-3 select-none font-mono text-[11px] leading-5 ${
            isTarget ? 'text-jb-blue font-bold' : 'text-jb-textDim/50'
          }`}>
            {l}
          </span>
          <span className="font-mono leading-5 flex-1 pr-4 overflow-x-hidden">
            <HtmlLine html={colors?.lines[l - colors.from]} text={text} re={matcher} boxed={isTarget} />
          </span>
        </div>
      );
    }

    if (endLine < allLines.length) {
      lines.push(
        <div key="below" className="text-jb-textDim/40 text-[10.5px] italic pl-14 py-0.5 select-none font-mono">
          ... {allLines.length - endLine} lines below
        </div>
      );
    }

    return lines;
  };

  return (
    <div className="flex-1 min-h-[220px] flex flex-col bg-jb-panel overflow-hidden">
      {/* PREVIEW SUB-HEADER */}
      <div className="h-7 bg-jb-sidebar border-b border-jb-border/70 px-3 flex items-center justify-between text-[11px] select-none shrink-0">
        {selectedMatch ? (() => {
          const targetFile = selectedMatch.filePath || selectedMatch.file || '';
          const fileName = targetFile.split(/[\\/]/).pop() || targetFile;
          let relDir = selectedMatch.relPath || targetFile;
          if (workspacePath && targetFile.startsWith(workspacePath)) {
            relDir = targetFile.substring(workspacePath.length).replace(/^[\\/]/, '');
          }
          relDir = relDir.replace(/[\\/][^\\/]*$/, '');
          return (
            <>
              <div className="flex items-center gap-2 truncate flex-1 mr-2">
                <span className="shrink-0">{getFileIcon(fileName)}</span>
                <span className="font-semibold text-white text-[12px] truncate">{fileName}</span>
                {relDir && (
                  <span className="text-jb-textDim/70 truncate text-[11px] font-mono">{relDir}</span>
                )}
              </div>
              <span className="text-jb-textDim font-mono text-[11px] shrink-0 px-1.5 py-0.5 rounded bg-jb-bg border border-jb-border/60">
                Line {selectedMatch.line}
              </span>
            </>
          );
        })() : (
          <span className="text-jb-textDim text-[11px]">Preview</span>
        )}
      </div>

      {/* PREVIEW CODE LINES */}
      <div
        ref={previewContainerRef}
        className="flex-1 overflow-y-auto bg-jb-bg/80 font-mono text-[12px] py-2 relative"
      >
        {renderPreview()}
      </div>
    </div>
  );
};
