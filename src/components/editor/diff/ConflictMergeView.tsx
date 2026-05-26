import React from 'react';
import { Check } from 'lucide-react';
import { ConflictSegment } from './typesAndMerge';

interface ConflictMergeViewProps {
  conflictSegments: ConflictSegment[];
  unresolvedConflictCount: number;
  isLoading: boolean;
  onChooseConflict: (index: number, choice: 'theirs' | 'ours' | 'both' | null) => void;
  onEditConflict: (index: number) => void;
  onCustomText: (index: number, text: string) => void;
  onChooseAllConflicts: (choice: 'theirs' | 'ours') => void;
  onApplyResolvedConflicts: () => void;
}

export const ConflictMergeView: React.FC<ConflictMergeViewProps> = ({
  conflictSegments,
  unresolvedConflictCount,
  isLoading,
  onChooseConflict,
  onEditConflict,
  onCustomText,
  onChooseAllConflicts,
  onApplyResolvedConflicts,
}) => (
  <div className="flex-1 h-full flex flex-col bg-jb-bg overflow-hidden font-sans">
    {/* Subheader: Theirs | » | Result | « | Yours */}
    <div className="h-7 bg-[#232529] border-b border-jb-border/60 flex items-center text-[11px] font-medium shrink-0">
      <div className="w-[32%] px-3 flex items-center justify-between text-jb-blue">
        <span className="truncate">
          {conflictSegments.find((s) => s.t === 'c')?.theirsLabel || 'Theirs (Incoming)'}
        </span>
        <span className="text-[10px] text-jb-textDim font-normal">Remote Revision</span>
      </div>
      <div className="w-[4%] flex justify-center text-jb-blue font-mono font-bold text-[12px]">»</div>
      <div className="w-[28%] px-3 flex items-center justify-between text-white font-semibold border-x border-jb-border/60">
        <span>Result</span>
        <span className="text-[10px] text-jb-textDim font-normal font-mono">
          {unresolvedConflictCount === 0 ? '✓ All Resolved' : `${unresolvedConflictCount} Unresolved`}
        </span>
      </div>
      <div className="w-[4%] flex justify-center text-jb-green font-mono font-bold text-[12px]">«</div>
      <div className="w-[32%] px-3 flex items-center justify-between text-jb-green">
        <span className="truncate">
          {conflictSegments.find((s) => s.t === 'c')?.oursLabel || 'Yours (Local)'}
        </span>
        <span className="text-[10px] text-jb-textDim font-normal">Your Version</span>
      </div>
    </div>

    {/* Scrollable 3-pane Conflict Segments */}
    <div className="flex-1 overflow-y-auto p-2 space-y-2 font-mono text-[12px]">
      {conflictSegments.map((seg, idx) => {
        if (seg.t === 'text') {
          return (
            <div
              key={idx}
              className="px-3 py-1 text-jb-textMuted bg-jb-bg/40 select-text whitespace-pre-wrap leading-5"
            >
              {seg.lines?.join('\n')}
            </div>
          );
        }

        const isChosenTheirs = seg.choice === 'theirs';
        const isChosenOurs = seg.choice === 'ours';
        const isChosenBoth = seg.choice === 'both';
        const isChosenCustom = seg.choice === 'custom';
        const isUnresolved = !seg.choice;

        return (
          <div
            key={idx}
            id={`conflict-block-${idx}`}
            className={`rounded border flex flex-row items-stretch transition-colors ${
              isUnresolved ? 'border-jb-amber/70 bg-jb-amber/5' : 'border-jb-green/60 bg-jb-green/5'
            }`}
          >
            {/* Left Pane: Theirs */}
            <div className="w-[32%] p-2.5 overflow-x-auto bg-jb-blue/5 border-r border-jb-border/60">
              <div className="flex items-center justify-between mb-1 text-[11px] text-jb-blue font-sans font-semibold">
                <span>{seg.theirsLabel || 'Theirs'}</span>
              </div>
              <pre className="text-jb-text whitespace-pre-wrap leading-5 text-[11.5px]">
                {seg.theirs?.join('\n')}
              </pre>
            </div>

            {/* Left Gutter: Arrow » into Result */}
            <div className="w-[4%] flex flex-col items-center justify-center p-1 border-r border-jb-border/60 bg-jb-panel/80">
              <button
                onClick={() => onChooseConflict(idx, 'theirs')}
                className={`w-7 h-7 flex items-center justify-center rounded text-[13px] font-bold font-mono transition-transform hover:scale-110 active:scale-95 shadow cursor-pointer ${
                  isChosenTheirs
                    ? 'bg-jb-blue text-white ring-2 ring-jb-blue/40'
                    : 'bg-[#2b2d30] text-jb-blue hover:bg-jb-blue hover:text-white border border-jb-blue/50'
                }`}
                title="Accept Theirs into Result (»)"
              >
                »
              </button>
            </div>

            {/* Middle Pane: Result */}
            <div className="w-[28%] p-2.5 overflow-x-auto bg-jb-bg flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-1 font-sans text-[11px]">
                  <span className="font-semibold text-white">Result</span>
                  {isUnresolved ? (
                    <span className="text-jb-amber font-medium">⚠ Not resolved</span>
                  ) : (
                    <span className="text-jb-green font-medium">
                      ✓ {isChosenTheirs ? 'From Theirs' : isChosenOurs ? 'From Yours' : isChosenCustom ? 'Edited' : 'Both'}
                    </span>
                  )}
                </div>
                {isUnresolved ? (
                  <div className="p-2 rounded bg-jb-amber/10 border border-dashed border-jb-amber/40 text-[11px] font-sans text-jb-amber text-center my-1">
                    Click <strong>»</strong> or <strong>«</strong> to accept a change
                  </div>
                ) : isChosenCustom ? (
                  <textarea
                    value={seg.custom || ''}
                    onChange={(e) => onCustomText(idx, e.target.value)}
                    rows={Math.min(14, (seg.custom || '').split('\n').length + 1)}
                    className="w-full bg-jb-panel border border-jb-blue/60 rounded p-1 text-white text-[11.5px] font-mono outline-none leading-5"
                  />
                ) : (
                  <pre className="text-white whitespace-pre-wrap leading-5 text-[11.5px] font-mono">
                    {isChosenTheirs
                      ? seg.theirs?.join('\n')
                      : isChosenOurs
                      ? seg.ours?.join('\n')
                      : [...(seg.ours || []), ...(seg.theirs || [])].join('\n')}
                  </pre>
                )}
              </div>

              {/* Both option or reset */}
              <div className="mt-2 pt-1.5 border-t border-jb-border/40 flex items-center gap-1.5 font-sans text-[10.5px]">
                <button
                  onClick={() => onChooseConflict(idx, 'both')}
                  className={`px-1.5 py-0.5 rounded border transition-colors ${
                    isChosenBoth
                      ? 'bg-jb-blue text-white border-jb-blue'
                      : 'bg-jb-bg border-jb-border hover:bg-jb-hover text-jb-textDim hover:text-white'
                  }`}
                  title="Accept both changes (Yours + Theirs)"
                >
                  Both
                </button>
                <button
                  onClick={() => onEditConflict(idx)}
                  className={`px-1.5 py-0.5 rounded border transition-colors ${
                    isChosenCustom
                      ? 'bg-jb-blue text-white border-jb-blue'
                      : 'bg-jb-bg border-jb-border hover:bg-jb-hover text-jb-textDim hover:text-white'
                  }`}
                  title="Edit the result by hand"
                >
                  Edit
                </button>
                {!isUnresolved && (
                  <button
                    onClick={() => onChooseConflict(idx, null)}
                    className="ml-auto px-1.5 py-0.5 rounded text-jb-textDim hover:text-jb-red hover:bg-jb-hover text-[10.5px]"
                    title="Reset conflict"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {/* Right Gutter: Arrow « into Result */}
            <div className="w-[4%] flex flex-col items-center justify-center p-1 border-l border-jb-border/60 bg-jb-panel/80">
              <button
                onClick={() => onChooseConflict(idx, 'ours')}
                className={`w-7 h-7 flex items-center justify-center rounded text-[13px] font-bold font-mono transition-transform hover:scale-110 active:scale-95 shadow cursor-pointer ${
                  isChosenOurs
                    ? 'bg-jb-green text-white ring-2 ring-jb-green/40'
                    : 'bg-[#2b2d30] text-jb-green hover:bg-jb-green hover:text-white border border-jb-green/50'
                }`}
                title="Accept Yours into Result («)"
              >
                «
              </button>
            </div>

            {/* Right Pane: Yours */}
            <div className="w-[32%] p-2.5 overflow-x-auto bg-jb-green/5 border-l border-jb-border/60">
              <div className="flex items-center justify-between mb-1 text-[11px] text-jb-green font-sans font-semibold">
                <span>{seg.oursLabel || 'Yours'}</span>
              </div>
              <pre className="text-jb-text whitespace-pre-wrap leading-5 text-[11.5px]">
                {seg.ours?.join('\n')}
              </pre>
            </div>
          </div>
        );
      })}
    </div>

    {/* Bottom Bar: Quick Accept & Apply */}
    <div className="h-11 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between shrink-0 text-[12px] font-sans">
      <div className="flex items-center gap-2">
        <button
          onClick={() => onChooseAllConflicts('theirs')}
          className="px-2.5 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-text hover:text-white"
        >
          Accept All Theirs (Left)
        </button>
        <button
          onClick={() => onChooseAllConflicts('ours')}
          className="px-2.5 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-text hover:text-white"
        >
          Accept All Yours (Right)
        </button>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[11.5px] text-jb-textDim mr-2">
          {unresolvedConflictCount === 0
            ? '✓ All conflicts resolved'
            : `${unresolvedConflictCount} unresolved conflict${unresolvedConflictCount > 1 ? 's' : ''}`}
        </span>
        <button
          onClick={onApplyResolvedConflicts}
          disabled={unresolvedConflictCount > 0 || isLoading}
          className="px-4 py-1.5 rounded font-medium text-white bg-jb-blue hover:bg-blue-600 disabled:opacity-40 transition-colors shadow flex items-center gap-1.5"
        >
          <Check className="w-3.5 h-3.5" />
          <span>Apply & Mark Resolved</span>
        </button>
      </div>
    </div>
  </div>
);
