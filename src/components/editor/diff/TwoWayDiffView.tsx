import React from 'react';
import { DiffEditor } from '@monaco-editor/react';
import { X, Info, AlertTriangle } from 'lucide-react';
import { GitBlameGutter } from '../GitBlameGutter';
import { GitBlameLine } from '../../../types/ide';
import { ErrorBoundary } from '../../common/ErrorBoundary';
import { MONACO_THEME } from '../../../theme/themeManager';
import { ChangeBlock } from './typesAndMerge';

interface TwoWayDiffViewProps {
  activeFile: string;
  refName: string;
  rightRef?: string;
  existsInHead: boolean;
  isLoading: boolean;
  isIdentical: boolean;
  wrapNotice: string | null;
  isBlameAnnotated: boolean;
  blameLines: GitBlameLine[];
  sideBySide: boolean;
  originalContent: string;
  modifiedContent: string;
  language: string;
  gutterActions: Array<{ change: ChangeBlock; left: number; top: number; visible: boolean }>;
  diffEditorRef: React.MutableRefObject<any>;
  diffContainerRef: React.RefObject<HTMLDivElement>;
  suppressSync: React.MutableRefObject<boolean>;
  lastLocalEditAt: React.MutableRefObject<number>;
  pendingContent: React.MutableRefObject<string | null>;
  editTimer: React.MutableRefObject<ReturnType<typeof setTimeout> | undefined>;
  syncRef: React.MutableRefObject<(content: string) => Promise<void>>;
  onDismissWrapNotice: () => void;
  onContextMenu: (pos: { x: number; y: number }) => void;
  onCloseBlame: () => void;
  onUpdateGutterPositions: () => void;
  onSyncLineChanges: () => void;
  onApplyHunk: (change: ChangeBlock) => void;
}

export const TwoWayDiffView: React.FC<TwoWayDiffViewProps> = ({
  activeFile,
  refName,
  rightRef,
  existsInHead,
  isLoading,
  isIdentical,
  wrapNotice,
  isBlameAnnotated,
  blameLines,
  sideBySide,
  originalContent,
  modifiedContent,
  language,
  gutterActions,
  diffEditorRef,
  diffContainerRef,
  suppressSync,
  lastLocalEditAt,
  pendingContent,
  editTimer,
  syncRef,
  onDismissWrapNotice,
  onContextMenu,
  onCloseBlame,
  onUpdateGutterPositions,
  onSyncLineChanges,
  onApplyHunk,
}) => (
  <>
    {/* SUBHEADER: HEAD vs LOCAL */}
    <div className="h-7 bg-[#232529] border-b border-jb-border/60 px-4 flex items-center justify-between text-[11px] text-jb-textDim shrink-0 font-medium">
      <div className="w-1/2 flex items-center gap-2">
        <span className="text-jb-amber font-mono">{refName}</span>
        <span>
          {existsInHead
            ? '(Revision from repository)'
            : '(File does not exist in HEAD - New File)'}
        </span>
      </div>
      <div className="w-1/2 flex items-center gap-2 pl-4 border-l border-jb-border/60">
        <span className="text-jb-green font-mono">
          {rightRef ? rightRef.slice(0, 8) : 'Working Copy'}
        </span>
        <span>{rightRef ? '(Revision from repository)' : '(Current local content)'}</span>
      </div>
    </div>

    {/* IDENTICAL CONTENT NOTIFICATION BANNER */}
    {!isLoading && isIdentical && (
      <div className="bg-[#2E3C4E]/80 border-b border-[#3d5677] px-4 py-1.5 flex items-center gap-2 text-[12px] text-[#A8C7FA]">
        <Info className="w-4 h-4 text-[#589DF6] shrink-0" />
        <span>
          Contents are identical. No differences detected between <strong>{refName}</strong> and
          your <strong>Working Copy</strong>.
        </span>
      </div>
    )}

    {/* END-OF-FILE / BOUNDARY NOTIFICATION */}
    {wrapNotice && (
      <div className="bg-[#3B3325]/90 border-b border-[#6b5a34] px-4 py-1.5 flex items-center gap-2 text-[12px] text-[#E2C08D] animate-fadeIn shrink-0">
        <AlertTriangle className="w-4 h-4 text-jb-amber shrink-0" />
        <span className="font-medium">{wrapNotice}</span>
        <button
          onClick={onDismissWrapNotice}
          className="ml-auto p-0.5 rounded hover:bg-black/20 text-[#E2C08D]"
          title="Dismiss"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    )}

    {/* DIFF EDITOR + CENTER GUTTER APPLY BUTTONS */}
    <div
      className="flex-1 w-full relative overflow-hidden bg-jb-bg flex flex-row"
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {isLoading ? (
        <div className="flex items-center justify-center h-full w-full text-jb-textDim text-[13px] animate-pulse">
          Loading diff comparison...
        </div>
      ) : (
        <>
          {isBlameAnnotated && (
            <GitBlameGutter
              editor={diffEditorRef.current?.getModifiedEditor?.()}
              blameLines={blameLines}
              onClose={onCloseBlame}
              onOpenDiff={(_hash) => {}}
              lineHeight={20}
            />
          )}
          <div ref={diffContainerRef} className="flex-1 h-full relative overflow-hidden">
            <ErrorBoundary>
              <DiffEditor
                key={`${activeFile}::${refName}::${rightRef ?? ''}`}
                original={originalContent}
                modified={modifiedContent}
                language={language}
                theme={MONACO_THEME}
                onMount={(diffEditor: any) => {
                  diffEditorRef.current = diffEditor;
                  const modifiedEditor = diffEditor.getModifiedEditor();
                  const originalEditor = diffEditor.getOriginalEditor();

                  const repaint = () => requestAnimationFrame(onUpdateGutterPositions);
                  originalEditor?.onDidScrollChange(repaint);
                  modifiedEditor?.onDidScrollChange(repaint);
                  originalEditor?.onDidLayoutChange(repaint);
                  modifiedEditor?.onDidLayoutChange(repaint);

                  if (modifiedEditor) {
                    modifiedEditor.onContextMenu((e: any) => {
                      e.event.preventDefault();
                      onContextMenu({ x: e.event.posx, y: e.event.posy });
                    });
                    // typing in the modified editor writes through to disk and the open tab (debounced 400ms)
                    modifiedEditor.onDidChangeModelContent(() => {
                      if (suppressSync.current) return;
                      lastLocalEditAt.current = Date.now();
                      const val = modifiedEditor.getModel()?.getValue() ?? '';
                      pendingContent.current = val;
                      clearTimeout(editTimer.current);
                      editTimer.current = setTimeout(() => {
                        editTimer.current = undefined;
                        pendingContent.current = null;
                        syncRef.current(val);
                      }, 400);
                    });
                  }
                  if (originalEditor) {
                    originalEditor.onContextMenu((e: any) => {
                      e.event.preventDefault();
                      onContextMenu({ x: e.event.posx, y: e.event.posy });
                    });
                  }

                  if (typeof diffEditor.onDidUpdateDiff === 'function') {
                    diffEditor.onDidUpdateDiff(() => {
                      onSyncLineChanges();
                    });
                  }
                  onSyncLineChanges();
                  setTimeout(onUpdateGutterPositions, 100);
                }}
                options={{
                  fontFamily: '"JetBrains Mono", Consolas, monospace',
                  fontSize: 13,
                  lineHeight: 20,
                  renderSideBySide: sideBySide,
                  readOnly: !!rightRef,
                  automaticLayout: true,
                  scrollBeyondLastLine: false,
                  minimap: { enabled: false },
                  enableSplitViewResizing: true,
                  renderIndicators: true,
                  renderOverviewRuler: false,
                  ignoreTrimWhitespace: false,
                  renderWhitespace: 'selection',
                }}
              />
            </ErrorBoundary>

            {/* Floating Center Gutter with Action Chevrons (») and Undo buttons (✕) */}
            {sideBySide &&
              !rightRef && (
                <>
                  {gutterActions.map((action, i) => (
                    <div
                      key={`hunk-${i}-${action.change.originalStartLineNumber}-${action.change.modifiedStartLineNumber}`}
                      style={{
                        position: 'absolute',
                        left: `${action.left}px`,
                        top: `${action.top}px`,
                        transform: 'translate(-50%, 0)',
                        zIndex: 25,
                      }}
                      className="pointer-events-auto"
                    >
                      <button
                        onClick={() => onApplyHunk(action.change)}
                        className="h-5 px-1.5 flex items-center justify-center rounded bg-[#2b2d30] hover:bg-jb-blue text-jb-blue hover:text-white border border-jb-blue/60 shadow-lg text-[11px] font-bold font-mono transition-transform hover:scale-110 active:scale-95 cursor-pointer"
                        title="Apply this change segment from left into your version (»)"
                      >
                        <span>»</span>
                      </button>
                    </div>
                  ))}
                </>
              )}
          </div>
        </>
      )}
    </div>
  </>
);
