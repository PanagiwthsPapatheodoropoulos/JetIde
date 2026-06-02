import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { GitStatus } from '../../../types/ide';
import { joinPath, isAbsolute } from '../../../utils/paths';
import { tabStore } from '../../../store/tabStore';
import { safeWrite } from '../../../utils/safeWrite';
import { ConflictSegment, parseConflictContent, buildMergedContent } from './typesAndMerge';

interface UseConflictResolutionArgs {
  activeFile: string | null;
  repoPath?: string;
  workspacePath: string;
  gitStatus: GitStatus | null;
  liveTabId?: string;
  originalContent: string;
  modifiedContent: string;
  refreshGit: () => Promise<void>;
  reloadTabsFromDisk: (paths: string[]) => Promise<void>;
  onClose: () => void;
}

export function useConflictResolution({
  activeFile,
  repoPath,
  workspacePath,
  gitStatus,
  liveTabId,
  originalContent,
  modifiedContent,
  refreshGit,
  reloadTabsFromDisk,
  onClose,
}: UseConflictResolutionArgs) {
  const [conflictSegments, setConflictSegments] = useState<ConflictSegment[]>([]);
  const [currentConflictIndex, setCurrentConflictIndex] = useState<number>(0);
  const [forceViewMode, setForceViewMode] = useState<'auto' | '2way' | '3way'>('auto');

  const conflictCount = useMemo(() => {
    const countIn = (text: string) => (text.match(/^<{7}[ \t]?.*$/gm) || []).length;
    return countIn(modifiedContent) + countIn(originalContent);
  }, [modifiedContent, originalContent]);

  const conflictMode = useMemo(() => {
    if (forceViewMode === '3way') return true;
    if (forceViewMode === '2way') return false;
    return conflictCount > 0;
  }, [forceViewMode, conflictCount]);

  // Parse conflict segments when in conflict mode. Remember what they were parsed from, so a re-render with the same
  // text never throws away the user's accept / edit choices.
  const parsedFromRef = useRef('');
  useEffect(() => {
    if (conflictCount > 0) {
      if (parsedFromRef.current === modifiedContent) return;
      parsedFromRef.current = modifiedContent;
      setConflictSegments(parseConflictContent(modifiedContent));
      setCurrentConflictIndex(0);
    } else {
      parsedFromRef.current = '';
      setConflictSegments([]);
    }
  }, [conflictCount, modifiedContent]);

  const resetConflicts = useCallback(() => {
    parsedFromRef.current = '';
    setConflictSegments([]);                // never let the previous file's resolution be applied to this one
  }, []);

  const clearConflictSegments = useCallback(() => {
    setConflictSegments([]);
  }, []);

  /** 3-Way Merge: Choose 'theirs' or 'ours' for a specific conflict block */
  const handleChooseConflict = (
    index: number,
    choice: 'theirs' | 'ours' | 'both' | null
  ) => {
    setConflictSegments((prev) =>
      prev.map((s, idx) => (idx === index && s.t === 'c' ? { ...s, choice } : s))
    );
  };

  /** 3-Way Merge: turn the Result of one conflict into free text */
  const handleEditConflict = (index: number) => {
    setConflictSegments((prev) =>
      prev.map((s, idx) => {
        if (idx !== index || s.t !== 'c') return s;
        const current =
          s.choice === 'custom' ? s.custom ?? ''
          : s.choice === 'theirs' ? (s.theirs || []).join('\n')
          : s.choice === 'both' ? [...(s.ours || []), ...(s.theirs || [])].join('\n')
          : (s.ours || []).join('\n');
        return { ...s, choice: 'custom', custom: current };
      })
    );
  };

  const handleCustomText = (index: number, text: string) =>
    setConflictSegments((prev) => prev.map((s, idx) => (idx === index && s.t === 'c' ? { ...s, custom: text } : s)));

  /** 3-Way Merge: Accept all theirs or accept all ours */
  const handleChooseAllConflicts = (choice: 'theirs' | 'ours') => {
    setConflictSegments((prev) =>
      prev.map((s) => (s.t === 'c' ? { ...s, choice } : s))
    );
  };

  /** 3-Way Merge: Apply resolved content to disk and mark resolved in Git */
  const handleApplyResolvedConflicts = async () => {
    if (!activeFile) return;
    const finalContent = buildMergedContent(conflictSegments);
    const gitRoot = repoPath || gitStatus?.repoPath || workspacePath;
    const fullPath = isAbsolute(activeFile) ? activeFile : joinPath(gitRoot, activeFile);

    try {
      await safeWrite(fullPath, finalContent);
      if (liveTabId) {
        tabStore.setContent(liveTabId, finalContent, false);
      }
      await fetch('/api/git/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath: gitRoot, file: activeFile, content: finalContent }),
      });
      await refreshGit();
      await reloadTabsFromDisk([fullPath]);
      window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
      onClose();
    } catch (e) {
      console.error('Failed to resolve conflicts', e);
    }
  };

  const unresolvedConflictCount = conflictSegments.filter((s) => s.t === 'c' && !s.choice).length;
  const totalConflictBlocks = conflictSegments.filter((s) => s.t === 'c').length;

  return {
    conflictSegments,
    currentConflictIndex,
    setCurrentConflictIndex,
    setForceViewMode,
    conflictCount,
    conflictMode,
    unresolvedConflictCount,
    totalConflictBlocks,
    resetConflicts,
    clearConflictSegments,
    handleChooseConflict,
    handleEditConflict,
    handleCustomText,
    handleChooseAllConflicts,
    handleApplyResolvedConflicts,
  };
}
