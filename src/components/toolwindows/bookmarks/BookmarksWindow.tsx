import React, { useState } from 'react';
import { useIDE } from '../../../context/IDEContext';
import { Bookmark, Trash2, Plus } from 'lucide-react';
import { cursorStore } from '../../../store/tabStore';

interface BookmarkItem {
  id: string;
  filePath: string;
  fileName: string;
  line: number;
  description: string;
}

export const BookmarksWindow: React.FC = () => {
  const { activeTab, openFile, workspacePath } = useIDE();
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>(() => {
    try {
      const stored = localStorage.getItem(`jetide_bookmarks_${workspacePath}`);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  React.useEffect(() => {
    const load = () => {
      try {
        const stored = localStorage.getItem(`jetide_bookmarks_${workspacePath}`);
        setBookmarks(stored ? JSON.parse(stored) : []);
      } catch { setBookmarks([]); }
    };
    load();
    window.addEventListener('jetide:bookmarks-changed', load);
    return () => window.removeEventListener('jetide:bookmarks-changed', load);
  }, [workspacePath]);

  const saveBookmarks = (items: BookmarkItem[]) => {
    setBookmarks(items);
    try {
      localStorage.setItem(`jetide_bookmarks_${workspacePath}`, JSON.stringify(items));
    } catch {}
    window.dispatchEvent(new CustomEvent('jetide:bookmarks-changed'));
  };

  const addCurrentLineBookmark = () => {
    if (!activeTab) return;
    const currentLine = cursorStore.get().line || 1;
    const dup = bookmarks.find((b) => b.filePath === activeTab.path && b.line === currentLine);
    if (dup) { saveBookmarks(bookmarks.filter((b) => b.id !== dup.id)); return; }   // second click on the same line toggles it off
    const newBm: BookmarkItem = {
      id: Date.now().toString(),
      filePath: activeTab.path,
      fileName: activeTab.name,
      line: currentLine,
      description: `Line ${currentLine} in ${activeTab.name}`
    };
    saveBookmarks([...bookmarks, newBm]);
  };

  const removeBookmark = (id: string) => {
    saveBookmarks(bookmarks.filter(b => b.id !== id));
  };

  return (
    <div className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden font-sans">
      {/* HEADER */}
      <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar text-jb-text">
        <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted">Bookmarks</span>
        <button
          onClick={addCurrentLineBookmark}
          className="p-1 hover:bg-jb-hover rounded text-jb-blue hover:text-white"
          title="Add Bookmark"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* LIST */}
      <div className="flex-1 overflow-y-auto p-1 space-y-1">
        {bookmarks.length === 0 ? (
          <div className="p-4 text-center text-jb-textDim text-[12px]">No bookmarks saved</div>
        ) : (
          bookmarks.map((bm) => (
            <div
              key={bm.id}
              onClick={() => {
                void openFile(bm.filePath, bm.fileName).then(() => {
                  setTimeout(() => {
                    window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line: bm.line } }));
                  }, 50);
                });
              }}
              className="p-2 rounded hover:bg-jb-hover cursor-pointer border border-jb-border/40 group relative"
            >
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5 font-medium text-white text-[12px]">
                  <Bookmark className="w-3 h-3 text-jb-amber fill-jb-amber" />
                  <span>{bm.fileName}</span>
                  <span className="text-jb-textDim font-mono text-[11px]">:{bm.line}</span>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeBookmark(bm.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-jb-red text-jb-textDim"
                  title="Remove Bookmark"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
              <div className="text-[11px] text-jb-textDim truncate font-mono">{bm.description}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
