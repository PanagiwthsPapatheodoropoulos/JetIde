import React, { useState } from 'react';
import { TabItem } from '../../types/ide';

export function useSplitView(tabs: TabItem[], activeTabId: string | null, tabsRef: React.MutableRefObject<TabItem[]>) {
  const [isSplit, setIsSplit] = useState<boolean>(false);
  const [splitTabId, setSplitTabIdState] = useState<string | null>(null);
  const [splitLayout, setSplitLayout] = useState<'right' | 'down' | 'quad'>('right');
  const [extraSplitTabIds, setExtraSplitTabIds] = useState<Array<string | null>>([null, null]);

  const openSplit = (layout: 'right' | 'down' | 'quad') => {
    const others = tabsRef.current.filter((t) => t.id !== activeTabId);
    const valid = !!splitTabId && tabsRef.current.some((t) => t.id === splitTabId);
    if (!valid) setSplitTabIdState(others[0]?.id ?? activeTabId);
    if (layout === 'quad') {
      setExtraSplitTabIds((prev) => [prev[0] ?? others[1]?.id ?? activeTabId, prev[1] ?? others[2]?.id ?? activeTabId]);
    }
    setSplitLayout(layout);
    setIsSplit(true);
  };

  const toggleSplitView = () => {
    if (isSplit) setIsSplit(false);
    else openSplit('right');
  };

  const closeSplitView = () => {
    setIsSplit(false);
    setSplitTabIdState(null);
    setExtraSplitTabIds([null, null]);
  };

  const setExtraSplitTabId = (index: number, id: string | null) =>
    setExtraSplitTabIds((prev) => prev.map((x, i) => (i === index ? id : x)));

  const setSplitTabId = (id: string | null) => {
    setSplitTabIdState(id);
  };

  const activeTab = tabs.find(t => t.id === activeTabId) || null;
  const splitTab = tabs.find(t => t.id === splitTabId) || activeTab;

  return {
    isSplit,
    setIsSplit,
    splitTabId,
    setSplitTabIdState,
    splitTab,
    splitLayout,
    extraSplitTabIds,
    setExtraSplitTabIds,
    openSplit,
    toggleSplitView,
    closeSplitView,
    setExtraSplitTabId,
    setSplitTabId,
  };
}
