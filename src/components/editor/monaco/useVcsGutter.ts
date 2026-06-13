import { useEffect } from 'react';
import { computeGutterChanges } from '../../../utils/blameSync';
import { themeColor } from '../../../theme/themeManager';
import { HEAD_CACHE_TTL_MS } from './editorConfig';

interface UseVcsGutterArgs {
  editorRef: React.MutableRefObject<any>;
  gutterDecorationsRef: React.MutableRefObject<any>;
  headContentCacheRef: React.MutableRefObject<Map<string, { content: string; timestamp: number }>>;
  filePath?: string;
  workspacePath: string;
  editorVersion: number;
}

/** Real-time VCS gutter (HEAD comparison). Driven by the Monaco model, so typing never re-renders React. */
export function useVcsGutter({
  editorRef,
  gutterDecorationsRef,
  headContentCacheRef,
  filePath,
  workspacePath,
  editorVersion,
}: UseVcsGutterArgs) {
  useEffect(() => {
    const editor = editorRef.current;
    gutterDecorationsRef.current?.clear?.();
    gutterDecorationsRef.current = null;
    if (!editor || !filePath || !workspacePath) return;

    let cancelled = false;
    let timer: any = null;
    let head: string | null = null;

    const apply = () => {
      const monaco = (window as any).monaco;
      const model = editor.getModel();
      if (cancelled || !monaco || !model || model.isDisposed()) return;
      if (!gutterDecorationsRef.current) gutterDecorationsRef.current = editor.createDecorationsCollection([]);
      if (head === null) { gutterDecorationsRef.current.clear(); return; }
      const diffs = computeGutterChanges(head, model.getValue());
      gutterDecorationsRef.current.set(
        diffs.map((d) => ({
          range: new monaco.Range(d.startLine, 1, d.endLine, 1),
          options: {
            isWholeLine: true,
            linesDecorationsClassName:
              d.type === 'added' ? 'jb-gutter-added' : d.type === 'deleted' ? 'jb-gutter-deleted' : 'jb-gutter-modified',
            overviewRuler: {
              color: d.type === 'added' ? themeColor('vcsAdded') : d.type === 'deleted' ? themeColor('vcsDeleted') : themeColor('blue'),
              position: monaco.editor.OverviewRulerLane.Left,
            },
          },
        }))
      );
    };

    const loadHead = async (force = false) => {
      const cacheKey = `${filePath}|HEAD`;
      const cached = headContentCacheRef.current.get(cacheKey);
      if (!force && cached && Date.now() - cached.timestamp < HEAD_CACHE_TTL_MS) { head = cached.content; apply(); return; }
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 10_000);
        const res = await fetch(
          `/api/git/file-at-head?path=${encodeURIComponent(workspacePath)}&file=${encodeURIComponent(filePath)}&ref=HEAD`,
          { signal: controller.signal }
        );
        clearTimeout(tid);
        const data = await res.json();
        if (cancelled) return;
        if (data.success && data.existsInHead && data.content !== undefined) {
          headContentCacheRef.current.set(cacheKey, { content: data.content, timestamp: Date.now() });
          head = data.content;
        } else {
          headContentCacheRef.current.delete(cacheKey);
          head = null;
        }
        apply();
      } catch {}
    };

    const onEdit = editor.onDidChangeModelContent(() => { clearTimeout(timer); timer = setTimeout(apply, 250); });
    const onRepo = () => { void loadHead(true); };
    window.addEventListener('jetide:git-refresh', onRepo);
    window.addEventListener('jetide:theme-changed', apply);       // overview-ruler colours follow the theme
    // 500 ms initial delay: gives the user time to settle on a tab before spawning `git show`.
    timer = setTimeout(() => void loadHead(), 500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      onEdit.dispose();
      window.removeEventListener('jetide:git-refresh', onRepo);
      window.removeEventListener('jetide:theme-changed', apply);
    };
  }, [filePath, workspacePath, editorVersion, editorRef, gutterDecorationsRef, headContentCacheRef]);
}
