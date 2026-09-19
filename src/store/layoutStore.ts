import { useSyncExternalStore } from 'react';
import type { ActiveToolWindow, ActiveBottomTab, ActiveRightToolWindow } from '../types/ide';

export interface LayoutState {
  activeToolWindow: ActiveToolWindow;
  bottomWindowOpen: boolean;
  activeBottomTab: ActiveBottomTab;
  activeRightToolWindow: ActiveRightToolWindow;
  sideBarPosition: 'left' | 'right';
  visibleStripeItems: Set<string>;
}

const isNewWin = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('newwin') === '1';
const initialWorkspace = typeof window !== 'undefined' ? localStorage.getItem('jetide_workspace') : null;
const initialRightOpen = typeof window !== 'undefined' ? localStorage.getItem('jetide_right_drawer_open') !== '0' : true;
const initialSideBarPos = (typeof window !== 'undefined' ? localStorage.getItem('jetide_sidebar_position') : null) === 'right' ? 'right' : 'left';
const MOBILE_STRIPE_IDS = ['logcat', 'devices'];
const initialVisibleItems: Set<string> = (() => {
  if (typeof window === 'undefined') return new Set<string>();
  const defaults = [
    'project', 'commit', 'structure', 'bookmarks', 'todo', 'buildtools', 'extensions',
    'terminal', 'run', 'debug', 'git', 'problems', 'tests', 'database', 'ai',
  ];
  let set: Set<string> | null = null;
  try {
    const raw = localStorage.getItem('jetide_visible_stripe_items');
    if (raw) set = new Set<string>(JSON.parse(raw));
  } catch { }
  if (!set) set = new Set([...defaults, ...MOBILE_STRIPE_IDS]);
  else {
    // existing users saved their list before the mobile tabs existed: add them once
    try {
      if (!localStorage.getItem('jetide_stripe_mobile_v1')) {
        MOBILE_STRIPE_IDS.forEach((i) => set!.add(i));
        localStorage.setItem('jetide_visible_stripe_items', JSON.stringify([...set]));
      }
    } catch { }
  }
  try { localStorage.setItem('jetide_stripe_mobile_v1', '1'); } catch { }
  return set;
})();

let state: LayoutState = {
  activeToolWindow: isNewWin ? 'none' : (initialWorkspace ? 'project' : 'none'),
  bottomWindowOpen: isNewWin ? false : !!initialWorkspace,
  activeBottomTab: 'terminal',
  activeRightToolWindow: isNewWin ? 'none' : (initialRightOpen ? 'ai' : 'none'),
  sideBarPosition: initialSideBarPos,
  visibleStripeItems: initialVisibleItems,
};

const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export const layoutStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  setActiveToolWindow: (tw: ActiveToolWindow) => {
    if (state.activeToolWindow === tw) return;
    state = { ...state, activeToolWindow: tw };
    notify();
  },
  setBottomWindowOpen: (open: boolean) => {
    if (state.bottomWindowOpen === open) return;
    state = { ...state, bottomWindowOpen: open };
    notify();
  },
  setActiveBottomTab: (tab: ActiveBottomTab) => {
    if (state.activeBottomTab === tab) return;
    state = { ...state, activeBottomTab: tab };
    notify();
  },
  toggleBottomTab: (tab: ActiveBottomTab) => {
    if (state.bottomWindowOpen && state.activeBottomTab === tab) {
      state = { ...state, bottomWindowOpen: false };
    } else {
      state = { ...state, activeBottomTab: tab, bottomWindowOpen: true };
    }
    notify();
  },
  toggleToolWindow: (tw: ActiveToolWindow) => {
    const next = state.activeToolWindow === tw ? 'none' : tw;
    state = { ...state, activeToolWindow: next };
    notify();
  },
  setActiveRightToolWindow: (tw: ActiveRightToolWindow) => {
    if (state.activeRightToolWindow === tw) return;
    state = { ...state, activeRightToolWindow: tw };
    try { localStorage.setItem('jetide_right_drawer_open', tw === 'ai' ? '1' : '0'); } catch {}
    notify();
  },
  toggleRightToolWindow: (tw: ActiveRightToolWindow) => {
    const next = state.activeRightToolWindow === tw ? 'none' : tw;
    state = { ...state, activeRightToolWindow: next };
    try { localStorage.setItem('jetide_right_drawer_open', next === 'ai' ? '1' : '0'); } catch {}
    notify();
  },
  toggleStripeItem: (id: string) => {
    const next = new Set(state.visibleStripeItems);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    state = { ...state, visibleStripeItems: next };
    try { localStorage.setItem('jetide_visible_stripe_items', JSON.stringify([...next])); } catch {}
    notify();
  },
  setSideBarPosition: (pos: 'left' | 'right') => {
    if (state.sideBarPosition === pos) return;
    state = { ...state, sideBarPosition: pos };
    try { localStorage.setItem('jetide_sidebar_position', pos); } catch {}
    notify();
  },
  toggleSideBarPosition: () => {
    const next = state.sideBarPosition === 'left' ? 'right' : 'left';
    state = { ...state, sideBarPosition: next };
    try { localStorage.setItem('jetide_sidebar_position', next); } catch {}
    notify();
  },
  resetStripeLayout: () => {
    const defaultItems = new Set([
      'project', 'commit', 'structure', 'bookmarks', 'todo', 'buildtools', 'extensions',
      'terminal', 'run', 'debug', 'git', 'problems', 'tests', 'database', 'ai', 'logcat', 'devices',
    ]);
    state = { ...state, sideBarPosition: 'left', visibleStripeItems: defaultItems };
    try {
      localStorage.removeItem('jetide_sidebar_position');
      localStorage.removeItem('jetide_visible_stripe_items');
    } catch {}
    notify();
  },
};

export function useLayoutState(): LayoutState {
  return useSyncExternalStore(layoutStore.subscribe, layoutStore.get);
}

export function useLayoutSelect<T>(sel: (s: LayoutState) => T): T {
  return useSyncExternalStore(layoutStore.subscribe, () => sel(layoutStore.get()));
}

export const {
  setActiveToolWindow,
  setBottomWindowOpen,
  setActiveBottomTab,
  toggleBottomTab,
  toggleToolWindow,
  setActiveRightToolWindow,
  toggleRightToolWindow,
  toggleStripeItem,
  setSideBarPosition,
  toggleSideBarPosition,
  resetStripeLayout,
} = layoutStore;
