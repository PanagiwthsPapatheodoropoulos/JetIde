import React, { useEffect, useRef } from 'react';
import { Markdown } from '../toolwindows/extensions/ExtensionsWindow';

interface MarkdownPreviewProps {
  content: string;
  filePath: string;
  editor?: any;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({ content, filePath, editor }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollingSourceRef = useRef<'editor' | 'preview' | null>(null);
  const scrollTimeoutRef = useRef<any>(null);

  const dirPath = filePath.replace(/[\\/][^\\/]+$/, '');
  const resolve = (u: string) => {
    let rel = u.split(/[?#]/)[0];
    try { rel = decodeURI(rel); } catch {}
    return `/api/fs/raw?path=${encodeURIComponent(`${dirPath}/${rel.replace(/^\.?[\\/]/, '')}`)}`;
  };

  useEffect(() => {
    if (!editor) return;

    const syncFromEditor = () => {
      if (scrollingSourceRef.current === 'preview') return;
      const container = containerRef.current;
      if (!container) return;

      scrollingSourceRef.current = 'editor';
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
      scrollTimeoutRef.current = setTimeout(() => {
        scrollingSourceRef.current = null;
      }, 100);

      const layout = typeof editor.getLayoutInfo === 'function' ? editor.getLayoutInfo() : null;
      const viewportHeight = layout?.height || 0;
      const scrollHeight = typeof editor.getScrollHeight === 'function' ? editor.getScrollHeight() : 0;
      const scrollTop = typeof editor.getScrollTop === 'function' ? editor.getScrollTop() : 0;

      const maxEditorScroll = scrollHeight - viewportHeight;
      const ratio = maxEditorScroll > 0 ? Math.min(1, Math.max(0, scrollTop / maxEditorScroll)) : 0;

      const maxPreviewScroll = container.scrollHeight - container.clientHeight;
      if (maxPreviewScroll > 0) {
        container.scrollTop = ratio * maxPreviewScroll;
      }
    };

    // Initial sync
    syncFromEditor();

    const disposable = typeof editor.onDidScrollChange === 'function'
      ? editor.onDidScrollChange(syncFromEditor)
      : null;

    return () => {
      if (disposable?.dispose) disposable.dispose();
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    };
  }, [editor, content]);

  const handlePreviewScroll = () => {
    if (!editor || scrollingSourceRef.current === 'editor') return;
    const container = containerRef.current;
    if (!container) return;

    scrollingSourceRef.current = 'preview';
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    scrollTimeoutRef.current = setTimeout(() => {
      scrollingSourceRef.current = null;
    }, 100);

    const maxPreviewScroll = container.scrollHeight - container.clientHeight;
    const ratio = maxPreviewScroll > 0 ? Math.min(1, Math.max(0, container.scrollTop / maxPreviewScroll)) : 0;

    const layout = typeof editor.getLayoutInfo === 'function' ? editor.getLayoutInfo() : null;
    const viewportHeight = layout?.height || 0;
    const scrollHeight = typeof editor.getScrollHeight === 'function' ? editor.getScrollHeight() : 0;
    const maxEditorScroll = scrollHeight - viewportHeight;

    if (maxEditorScroll > 0 && typeof editor.setScrollTop === 'function') {
      editor.setScrollTop(ratio * maxEditorScroll);
    }
  };

  return (
    <div
      ref={containerRef}
      onScroll={handlePreviewScroll}
      className="h-full w-full bg-jb-bg overflow-auto p-6 select-text font-sans"
    >
      <div className="max-w-3xl mx-auto prose prose-invert">
        <Markdown text={content} base="" resolve={resolve} allowRemoteImages={false} />
      </div>
    </div>
  );
};
