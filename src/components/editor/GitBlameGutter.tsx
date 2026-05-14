import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { GitBlameLine } from '../../types/ide';
import { Copy, Check, GitCommit, Split, X, Clock, User } from 'lucide-react';
import { buildShiftedBlameMap } from '../../utils/blameSync';

interface GitBlameGutterProps {
  editor: any;
  blameLines: GitBlameLine[];
  baseContent?: string;
  currentContent?: string;
  onClose: () => void;
  onOpenDiff: (hash: string) => void;
  lineHeight?: number;
}

// Generate deterministic subtle commit color tint
function getCommitTint(hash: string): string {
  if (!hash || hash === '0000000000000000000000000000000000000000') {
    return 'border-l-jb-amber/40 bg-jb-amber/5';
  }
  const TINTS = [
    'border-l-blue-500/50 bg-blue-500/5',
    'border-l-emerald-500/50 bg-emerald-500/5',
    'border-l-purple-500/50 bg-purple-500/5',
    'border-l-amber-500/50 bg-amber-500/5',
    'border-l-cyan-500/50 bg-cyan-500/5',
    'border-l-rose-500/50 bg-rose-500/5',
  ];
  let val = 0;
  for (let i = 0; i < Math.min(hash.length, 8); i++) {
    val += hash.charCodeAt(i);
  }
  return TINTS[val % TINTS.length];
}

export const GitBlameGutter: React.FC<GitBlameGutterProps> = ({
  editor,
  blameLines,
  baseContent,
  currentContent,
  onClose,
  onOpenDiff,
  lineHeight = 22,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [lh, setLh] = useState(lineHeight);
  const [, setTick] = useState(0);
  const rafRef = useRef(0);
  const repaint = React.useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; setTick((t) => (t + 1) % 1_000_000); });
  }, []);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);
  useEffect(() => {
    if (!editor) return;
    const mon = (window as any).monaco;
    const read = () => { try { const v = editor.getOption(mon.editor.EditorOption.lineHeight); if (v) setLh(v); } catch {} };
    read();
    const subs = [
      editor.onDidChangeConfiguration(read),
      // move the rows with the editor synchronously, re-render only to change WHICH rows exist
      editor.onDidScrollChange((e: any) => {
        if (innerRef.current) innerRef.current.style.transform = `translateY(${-e.scrollTop}px)`;
        repaint();
      }),
      editor.onDidLayoutChange(repaint),
      editor.onDidChangeModel(repaint),
      editor.onDidChangeModelContent(repaint),
      editor.onDidChangeHiddenAreas?.(repaint),
      editor.onDidContentSizeChange?.(repaint),
    ];
    repaint();                      // the editor may already be scrolled when the gutter opens
    return () => subs.forEach((s) => s?.dispose?.());
  }, [editor, repaint]);
  const [hoveredHash, setHoveredHash] = useState<string | null>(null);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const cancelHide = () => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
  };
  const scheduleHide = () => {
    cancelHide();
    hideTimerRef.current = window.setTimeout(() => {
      setHoveredHash(null);
      setActivePopover(null);
    }, 180);
  };
  useEffect(() => () => cancelHide(), []);
  const [activePopover, setActivePopover] = useState<{
    blame: GitBlameLine;
    x: number;
    y: number;
  } | null>(null);
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [gutterMenu, setGutterMenu] = useState<{
    x: number;
    y: number;
    blame: GitBlameLine;
  } | null>(null);

  // Close gutter context menu on click or escape
  useEffect(() => {
    if (!gutterMenu) return;
    const handleClose = () => setGutterMenu(null);
    const handleDown = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('[data-ctx-menu]')) setGutterMenu(null); };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGutterMenu(null);
    };
    window.addEventListener('mousedown', handleDown, true);
    window.addEventListener('contextmenu', handleDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('jetide:close-context-menus', handleClose);
    return () => {
      window.removeEventListener('mousedown', handleDown, true);
      window.removeEventListener('contextmenu', handleDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('jetide:close-context-menus', handleClose);
    };
  }, [gutterMenu]);

  // Handle mouse wheel over the gutter to scroll editor
  const handleWheel = (e: React.WheelEvent) => {
    if (!editor) return;
    editor.setScrollTop(editor.getScrollTop() + e.deltaY);
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedHash(text);
    setTimeout(() => setCopiedHash(null), 2000);
  };

  // Map blame lines by line number (dynamically shifted according to unsaved edits)
  const blameByLine = React.useMemo(() => {
    // no live buffer given (diff viewer): blame line numbers already match the file 1:1
    if (baseContent === undefined || currentContent === undefined) {
      return new Map<number, GitBlameLine | undefined>(blameLines.map((b) => [b.line, b] as const));
    }
    return buildShiftedBlameMap(blameLines, baseContent, currentContent);
  }, [blameLines, baseContent, currentContent]);

  const gutterModel = editor?.getModel?.();
  const gutterScroll: number = editor?.getScrollTop?.() ?? 0;
  const visible: Array<{ n: number; top: number; h: number }> = [];
  if (editor && gutterModel && !gutterModel.isDisposed?.()) {
    for (const r of editor.getVisibleRanges?.() ?? []) {
      for (let n = r.startLineNumber; n <= r.endLineNumber; n++) {
        const top = editor.getTopForLineNumber(n);
        const h = editor.getBottomForLineNumber(n) - top;
        if (h > 0) visible.push({ n, top, h });
      }
    }
  }

  return (
    <div
      className="w-[210px] h-full bg-[#26282b] border-r border-jb-border/80 flex flex-col shrink-0 select-none text-[11px] font-mono relative z-10"
      onWheel={handleWheel}
    >
      {/* Close button floats over the gutter so it does not shift annotations away from their editor lines */}
      <button
        onClick={onClose}
        className="absolute top-0.5 right-0.5 z-20 w-4 h-4 rounded flex items-center justify-center bg-[#1e1f22]/80 opacity-60 hover:opacity-100 hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors"
        title="Close annotations"
      >
        <X className="w-3 h-3" />
      </button>

      {/* Scrollable Annotations Column */}
      <div
        ref={containerRef}
        className="flex-1 w-full overflow-hidden relative no-scrollbar"
        style={{ scrollBehavior: 'auto' }}
      >
        <div ref={innerRef} style={{ height: '100%', position: 'relative', transform: `translateY(${-gutterScroll}px)` }}>
          {visible.map(({ n: lineNum, top, h }) => {
            const blame = blameByLine.get(lineNum);
            if (!blame) {
              return (
                <div
                  key={lineNum}
                  style={{ height: h, top }}
                  className="absolute left-0 right-0 px-2 flex items-center italic text-jb-textDim/60"
                >
                  {baseContent !== undefined && blameLines.length > 0 ? 'Not committed' : '-'}
                </div>
              );
            }

            const isCurrentHovered = hoveredHash === blame.hash;
            const tintClass = getCommitTint(blame.hash);
            const isUncommitted = blame.hash.startsWith('0000000');

            return (
              <div
                key={lineNum}
                style={{ height: h, top }}
                onMouseEnter={(e) => {
                  cancelHide();
                  setHoveredHash(blame.hash);
                  const rect = e.currentTarget.getBoundingClientRect();
                  setActivePopover({
                    blame,
                    x: rect.right + 4,
                    y: Math.min(rect.top, window.innerHeight - 240),
                  });
                }}
                onMouseLeave={scheduleHide}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelHide();
                  window.dispatchEvent(new CustomEvent('jetide:close-context-menus'));
                  setActivePopover(null);
                  setGutterMenu({
                    x: Math.min(e.clientX, window.innerWidth - 220),
                    y: Math.min(e.clientY, window.innerHeight - 200),
                    blame,
                  });
                }}
                onClick={() => { if (!isUncommitted) onOpenDiff(blame.hash); }}
                className={`absolute left-0 right-0 px-2 flex items-center justify-between border-l-2 cursor-pointer transition-colors ${tintClass} ${
                  isCurrentHovered ? 'bg-jb-blue/20 text-white' : 'text-jb-textDim hover:text-white'
                }`}
                title="Click to view diff comparison (Right click for options)"
              >
                {/* Short hash & author */}
                <div className="flex items-center gap-1.5 truncate max-w-[130px]">
                  <span className={isUncommitted ? 'text-jb-amber' : 'text-jb-textMuted'}>
                    {isUncommitted ? 'Not Committed' : blame.shortHash}
                  </span>
                  {!isUncommitted && (
                    <span className="truncate text-jb-text/80 text-[10.5px]">
                      {blame.author.split(' ')[0]}
                    </span>
                  )}
                </div>

                {/* Relative date */}
                <span className="text-[10px] text-jb-textDim shrink-0">
                  {blame.relativeTime}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* IntelliJ Commit Details Tooltip Card */}
      {activePopover && (
        <div
          style={{
            position: 'fixed',
            left: activePopover.x,
            top: activePopover.y,
            zIndex: 9999,
          }}
          className="w-80 bg-[#2b2d30] border border-[#4b4e54] rounded shadow-2xl p-3 text-[12px] font-sans text-jb-text pointer-events-auto select-text animate-in fade-in duration-100"
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
        >
          <div className="flex items-start justify-between gap-2 border-b border-jb-border/80 pb-2 mb-2">
            <div className="flex items-center gap-2 truncate">
              <div className="w-6 h-6 rounded-full bg-jb-blue/20 border border-jb-blue/40 flex items-center justify-center text-jb-blue font-bold text-[11px] shrink-0">
                {activePopover.blame.author.charAt(0).toUpperCase()}
              </div>
              <div className="truncate">
                <div className="font-medium text-white truncate">
                  {activePopover.blame.author}
                </div>
                {activePopover.blame.authorMail && (
                  <div className="text-[10.5px] text-jb-textDim truncate">
                    {activePopover.blame.authorMail}
                  </div>
                )}
              </div>
            </div>

            <span className="text-[11px] text-jb-textDim shrink-0 flex items-center gap-1">
              <Clock className="w-3 h-3 text-jb-textDim" />
              {activePopover.blame.relativeTime}
            </span>
          </div>

          {/* Commit Message */}
          <div className="font-mono text-[12px] text-white/90 bg-[#1e1f22] p-2 rounded border border-jb-border/50 mb-2.5 whitespace-pre-wrap max-h-24 overflow-y-auto no-scrollbar">
            {activePopover.blame.summary || 'No commit message'}
          </div>

          {/* Metadata Row */}
          <div className="flex items-center justify-between text-[11px] text-jb-textDim pt-1 border-t border-jb-border/60">
            <div className="flex items-center gap-1.5 font-mono">
              <span className="text-jb-textMuted">{activePopover.blame.shortHash}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  copyToClipboard(activePopover.blame.hash);
                }}
                className="p-1 rounded hover:bg-jb-hover hover:text-white transition-colors"
                title="Copy commit hash"
              >
                {copiedHash === activePopover.blame.hash ? (
                  <Check className="w-3 h-3 text-jb-green" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
            </div>

            {activePopover.blame.hash !== '0000000000000000000000000000000000000000' && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDiff(activePopover.blame.hash);
                }}
                className="flex items-center gap-1 px-2 py-1 rounded bg-jb-blue/20 hover:bg-jb-blue/30 text-jb-blue font-medium transition-colors cursor-pointer text-[11.5px]"
              >
                <Split className="w-3 h-3" />
                <span>Show Diff</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Gutter Context Menu (Close Annotations / Diff / Copy) */}
      {gutterMenu &&
        createPortal(
          <div
            data-ctx-menu
            className="fixed z-[9999] bg-[#2b2d30] border border-[#43454b] rounded shadow-2xl py-1 px-1 min-w-[210px] text-[12px] font-sans text-jb-text select-none animate-in fade-in zoom-in-95 duration-75"
            style={{ left: gutterMenu.x, top: gutterMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => {
                onClose();
                setGutterMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-[#3574f0] hover:text-white rounded flex items-center gap-2 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5 text-jb-red" />
              <span>Close Annotations</span>
            </button>

            {!gutterMenu.blame.hash.startsWith('0000000') && (
              <>
                <div className="h-px bg-[#43454b] my-1" />

                <button
                  onClick={() => {
                    onOpenDiff(gutterMenu.blame.hash);
                    setGutterMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-[#3574f0] hover:text-white rounded flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <GitCommit className="w-3.5 h-3.5 text-jb-blue" />
                  <span>Show Diff for Commit</span>
                </button>

                <button
                  onClick={() => {
                    copyToClipboard(gutterMenu.blame.hash);
                    setGutterMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-[#3574f0] hover:text-white rounded flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5 text-jb-textMuted" />
                  <span>Copy Revision ({gutterMenu.blame.shortHash})</span>
                </button>
              </>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
