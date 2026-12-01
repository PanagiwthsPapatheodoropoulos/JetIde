import React from 'react';
import Editor, { BeforeMount } from '@monaco-editor/react';
import { X } from 'lucide-react';
import { getFileIcon } from '../../icons/FileIcons';
import { ImageViewer } from '../ImageViewer';
import { PdfViewer } from '../PdfViewer';
import { TabItem, TAB_DRAG_MIME } from '../../../types/ide';
import { tabStore } from '../../../store/tabStore';
import { MONACO_THEME } from '../../../theme/themeManager';
import { toModelUri } from './editorConfig';

interface SplitPanesContentProps {
  activeTab: TabItem;
  splitTab: TabItem;
  splitLayout: 'right' | 'down' | 'quad';
  tabs: TabItem[];
  extraSplitTabIds: (string | null)[];
  extraPaneTabsRef: React.MutableRefObject<TabItem[]>;
  splitEditorRef: React.MutableRefObject<any>;
  splitTabRef: React.MutableRefObject<TabItem | null>;
  monacoRef: React.MutableRefObject<any>;
  editorOptions: Record<string, unknown>;
  blameGutter: React.ReactNode;
  primaryEditor: React.ReactNode;
  setEditorVersion: React.Dispatch<React.SetStateAction<number>>;
  handleEditorBeforeMount: BeforeMount;
  setupEditorInstance: (editor: any, monaco: any, getTab: () => any) => void;
  updateTabContent: (id: string, content: string) => void;
  setSplitTabId: (id: string | null) => void;
  setExtraSplitTabId: (index: number, id: string) => void;
  closeSplitView: () => void;
}

export const SplitPanesContent: React.FC<SplitPanesContentProps> = ({
  activeTab,
  splitTab,
  splitLayout,
  tabs,
  extraSplitTabIds,
  extraPaneTabsRef,
  splitEditorRef,
  splitTabRef,
  monacoRef,
  editorOptions,
  blameGutter,
  primaryEditor,
  setEditorVersion,
  handleEditorBeforeMount,
  setupEditorInstance,
  updateTabContent,
  setSplitTabId,
  setExtraSplitTabId,
  closeSplitView,
}) => {
  const extraTabs: TabItem[] = splitLayout === 'quad'
    ? extraSplitTabIds.map((id) => tabs.find((t) => t.id === id) ?? activeTab)
    : [];
  extraPaneTabsRef.current = extraTabs;

  // panes 3 and 4 of the 4-way grid
  const renderExtraPane = (tab: TabItem, k: number) => (
    <div
      key={`extra-pane-${k}`}
      className="flex-1 min-w-0 min-h-0 h-full flex flex-col relative bg-jb-bg border-r border-b border-jb-border"
      onDragOver={(e) => { if (e.dataTransfer.types.includes(TAB_DRAG_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
      onDrop={(e) => {
        const t = tabs.find((x) => x.path === e.dataTransfer.getData(TAB_DRAG_MIME));
        if (t) { e.preventDefault(); setExtraSplitTabId(k, t.id); }
      }}
    >
      <div className="h-7 bg-jb-sidebar/80 border-b border-jb-border/60 px-2 flex items-center justify-between text-[11px] shrink-0 select-none">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 mr-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setExtraSplitTabId(k, t.id)}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] transition-colors shrink-0 ${
                t.id === tab.id
                  ? 'bg-jb-bg text-white font-medium border border-jb-border/80 shadow-sm'
                  : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/60'
              }`}
              title={t.path}
            >
              <span className="scale-90 shrink-0">{getFileIcon(t.name)}</span>
              <span className="truncate max-w-[120px]">{t.name}</span>
            </button>
          ))}
        </div>
        <button onClick={closeSplitView} className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors shrink-0" title="Close Split View">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex-1 w-full h-full relative overflow-hidden">
        {tab.isImage ? (
          <ImageViewer filePath={tab.path} fileName={tab.name} />
        ) : tab.isPdf ? (
          <PdfViewer filePath={tab.path} fileName={tab.name} />
        ) : (
          <Editor
            path={toModelUri(tab.path)}
            height="100%"
            width="100%"
            keepCurrentModel
            defaultLanguage={tab.language}
            defaultValue={tabStore.getContent(tab.id)}
            theme={MONACO_THEME}
            beforeMount={handleEditorBeforeMount}
            onMount={(editor, monaco) => {
              monacoRef.current = monaco;
              setEditorVersion((v) => v + 1);
              setupEditorInstance(editor, monaco, () => extraPaneTabsRef.current[k] ?? tab);
            }}
            onChange={(value) => { if (value !== undefined) updateTabContent(tab.id, value); }}
            options={{ ...editorOptions, readOnly: Boolean(tab.isReadOnly || tab.isDecompiled) }}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className={`flex-1 w-full h-full overflow-hidden ${splitLayout === 'quad' ? 'grid grid-cols-2 grid-rows-2' : splitLayout === 'down' ? 'flex flex-col' : 'flex flex-row'}`}>
      {/* LEFT PANE */}
      <div className="flex-1 min-w-0 min-h-0 h-full flex flex-col border-r border-b border-jb-border relative">
        <div className="h-7 bg-jb-sidebar/80 border-b border-jb-border/60 px-3 flex items-center justify-between text-[11px] text-jb-textDim shrink-0 select-none">
          <div className="flex items-center gap-1.5 truncate">
            {getFileIcon(activeTab.name)}
            <span className="text-white font-medium truncate">{activeTab.name}</span>
          </div>
          <span className="text-jb-textDim opacity-50 truncate text-[10.5px] max-w-[200px]">{activeTab.path}</span>
        </div>
        <div className="flex-1 w-full h-full flex flex-row relative overflow-hidden">
          {blameGutter}
          <div className="flex-1 h-full relative overflow-hidden">{primaryEditor}</div>
        </div>
      </div>

      {/* RIGHT PANE */}
      <div
        className="flex-1 min-w-0 min-h-0 h-full flex flex-col relative bg-jb-bg border-r border-b border-jb-border"
        onDragOver={(e) => { if (e.dataTransfer.types.includes(TAB_DRAG_MIME)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
        onDrop={(e) => {
          const t = tabs.find((x) => x.path === e.dataTransfer.getData(TAB_DRAG_MIME));
          if (t) { e.preventDefault(); setSplitTabId(t.id); }
        }}
      >
        <div className="h-7 bg-jb-sidebar/80 border-b border-jb-border/60 px-2 flex items-center justify-between text-[11px] shrink-0 select-none">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 mr-2">
            {tabs.map((t) => {
              const isSelected = t.id === splitTab.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setSplitTabId(t.id)}
                  className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] transition-colors shrink-0 ${
                    isSelected
                      ? 'bg-jb-bg text-white font-medium border border-jb-border/80 shadow-sm'
                      : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/60'
                  }`}
                  title={t.path}
                >
                  <span className="scale-90 shrink-0">{getFileIcon(t.name)}</span>
                  <span className="truncate max-w-[120px]">{t.name}</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={closeSplitView}
              className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors"
              title="Close Split View"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 w-full h-full relative overflow-hidden">
          {splitTab.isImage ? (
            <ImageViewer filePath={splitTab.path} fileName={splitTab.name} />
          ) : splitTab.isPdf ? (
            <PdfViewer filePath={splitTab.path} fileName={splitTab.name} />
          ) : (
            <Editor
              path={toModelUri(splitTab.path)}
              height="100%"
              width="100%"
              keepCurrentModel
              defaultLanguage={splitTab.language}
              defaultValue={tabStore.getContent(splitTab.id)}
              theme={MONACO_THEME}
              beforeMount={handleEditorBeforeMount}
              onMount={(editor, monaco) => {
                splitEditorRef.current = editor;
                monacoRef.current = monaco;
                setEditorVersion((v) => v + 1);
                setupEditorInstance(editor, monaco, () => splitTabRef.current);
              }}
              onChange={(value) => {
                if (value !== undefined) updateTabContent(splitTab.id, value);
              }}
              options={editorOptions}
            />
          )}
        </div>
      </div>
      {extraTabs.map((t, k) => renderExtraPane(t, k))}
    </div>
  );
};

interface DragSplitOverlayProps {
  tabs: TabItem[];
  onDone: () => void;
  openSplit: (layout: 'right' | 'down' | 'quad') => void;
  setSplitTabId: (id: string | null) => void;
}

export const DragSplitOverlay: React.FC<DragSplitOverlayProps> = ({
  tabs,
  onDone,
  openSplit,
  setSplitTabId,
}) => (
  <div className="absolute inset-0 z-30 pointer-events-none">
    {([
      ['right', 'right-0 top-0 bottom-0 w-1/2', 'Drop to Split Right'],
      ['down', 'left-0 bottom-0 w-1/2 h-1/2', 'Drop to Split Down'],
    ] as const).map(([layout, pos, label]) => (
      <div
        key={layout}
        className={`absolute ${pos} pointer-events-auto flex items-center justify-center bg-jb-blue/15 border-2 border-dashed border-jb-blue/60 text-jb-blue text-[12px] font-medium`}
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
        onDrop={(e) => {
          e.preventDefault();
          const t = tabs.find((x) => x.path === e.dataTransfer.getData(TAB_DRAG_MIME));
          onDone();
          openSplit(layout);
          if (t) setSplitTabId(t.id);
        }}
      >
        {label}
      </div>
    ))}
  </div>
);
