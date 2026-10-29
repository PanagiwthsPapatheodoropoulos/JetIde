import type * as Monaco from 'monaco-editor';

interface Target { name: string; file: string; line: number }
interface NavItem { kind: 'up' | 'down' | 'route'; label: string; targets: Target[]; route?: string }

let styled = false;
function injectStyles() {
  if (styled || typeof document === 'undefined') return;
  styled = true;
  const s = document.createElement('style');
  s.textContent = `
    .jb-gn {
      cursor: pointer !important;
      display: inline-flex !important;
      align-items: center;
      justify-content: center;
      width: 18px !important;
      height: 18px !important;
      border-radius: 4px;
      background-repeat: no-repeat;
      background-position: center;
      background-size: 14px 14px;
      pointer-events: auto !important;
      transition: background-color 0.15s ease, transform 0.1s ease, box-shadow 0.15s ease;
      box-sizing: border-box;
      z-index: 20;
    }
    .jb-gn:hover {
      background-color: rgba(255, 255, 255, 0.22) !important;
      box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.3);
      transform: scale(1.15);
    }
    .jb-gn:active {
      background-color: rgba(53, 116, 240, 0.45) !important;
      transform: scale(0.92);
    }
    .jb-gn-up {
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='%2359A869' d='M8 1.5l4.5 5h-3v8h-3v-8h-3z'/%3E%3Crect x='2' y='1' width='12' height='1.5' rx='0.5' fill='%2359A869'/%3E%3C/svg%3E");
    }
    .jb-gn-down {
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='%233592C4' d='M8 14.5l4.5-5h-3v-8h-3v8h-3z'/%3E%3Crect x='2' y='13.5' width='12' height='1.5' rx='0.5' fill='%233592C4'/%3E%3C/svg%3E");
    }
    .jb-gn-both {
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='%2359A869' d='M5 2l3 3.5H6.2v6.5H3.8V5.5H2z'/%3E%3Cpath fill='%233592C4' d='M11 14l3-3.5h-1.8V4h-2.4v6.5H8z'/%3E%3C/svg%3E");
    }
    .jb-gn-route {
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%2368B63E' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='8' cy='8' r='6.2'/%3E%3Cpath d='M1.8 8h12.4M8 1.8a10 10 0 0 0 0 12.4M8 1.8a10 10 0 0 1 0 12.4'/%3E%3C/svg%3E");
    }
  `;
  document.head.appendChild(s);
}

function showPopup(x: number, y: number, list: NavItem[], jump: (t: Target) => void) {
  document.getElementById('jb-gn-popup')?.remove();
  const box = document.createElement('div');
  box.id = 'jb-gn-popup';
  Object.assign(box.style, {
    position: 'fixed', left: `${Math.max(4, Math.min(x, window.innerWidth - 340))}px`, top: `${Math.max(4, Math.min(y, window.innerHeight - 270))}px`,
    zIndex: '400', minWidth: '280px', maxHeight: '260px', overflowY: 'auto', background: '#2b2d30', border: '1px solid #43454b',
    borderRadius: '6px', boxShadow: '0 8px 24px rgba(0,0,0,.5)', padding: '4px', font: '12.5px sans-serif', color: '#dfe1e5',
  } as Partial<CSSStyleDeclaration>);
  const close = () => { box.remove(); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', esc, true); };
  const outside = (ev: MouseEvent) => { if (!box.contains(ev.target as Node)) close(); };
  const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') close(); };
  const row = (text: string, hint: string, onClick: () => void) => {
    const r = document.createElement('div');
    r.textContent = text;
    Object.assign(r.style, { padding: '4px 8px', cursor: 'pointer', borderRadius: '4px', display: 'flex', justifyContent: 'space-between', gap: '12px' });
    if (hint) { const h = document.createElement('span'); h.textContent = hint; h.style.color = '#868a91'; h.style.fontSize = '11px'; r.appendChild(h); }
    r.onmouseenter = () => { r.style.background = '#3574f0'; };
    r.onmouseleave = () => { r.style.background = ''; };
    r.onclick = (e) => { e.stopPropagation(); close(); onClick(); };
    box.appendChild(r);
  };
  for (const it of list) {
    const head = document.createElement('div');
    head.textContent = it.label;
    Object.assign(head.style, { padding: '3px 8px', color: '#868a91', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.04em' });
    box.appendChild(head);
    if (it.kind === 'route') row('Copy path', it.route ?? '', () => { void navigator.clipboard?.writeText(it.route ?? ''); });
    for (const t of it.targets) row(t.name, `${t.file.split(/[\\/]/).pop()}:${t.line}`, () => jump(t));
  }
  document.body.appendChild(box);
  setTimeout(() => {
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', esc, true);
  }, 0);
}

/**
 * Gutter icons: ↑ implements / overrides, ↓ implemented / overridden in (Java, from a static type scan),
 * and a route badge on Spring @*Mapping handlers (Java + Kotlin). Click = jump (popup when there are several targets).
 */
export function attachGutterNav(
  editor: any,
  monaco: typeof Monaco,
  getTab: () => any,
  getWorkspace: () => string,
  onNavigate?: (filePath: string, line: number, column?: number) => void
): () => void {
  injectStyles();
  const lane = (monaco.editor as any).GlyphMarginLane?.Right;       // keeps our icons next to (not on top of) breakpoints
  let collection: any = null;
  let colModel: any = null;
  let items = new Map<number, NavItem[]>();
  let seq = 0;
  let timer: any = null;
  let disposed = false;

  const clear = () => { items = new Map(); collection?.clear?.(); };

  const doJump = (t: Target) => {
    if (onNavigate) {
      onNavigate(t.file, t.line, 1);
    } else {
      window.dispatchEvent(new CustomEvent('jetide:open-definition', { detail: { filePath: t.file, line: t.line, column: 1 } }));
    }
  };

  const refresh = async () => {
    const tab = getTab();
    const model = editor.getModel();
    const ws = getWorkspace();
    if (disposed || !tab || !model || model.isDisposed() || !ws || tab.isReadOnly || tab.isDecompiled || !/\.(java|kt)$/i.test(tab.path)) { clear(); return; }
    const my = ++seq;
    let d: any;
    try {
      const res = await fetch('/api/dev/gutter/java', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: ws, file: tab.path, code: model.getValue() }),
      });
      d = await res.json();
    } catch { return; }
    if (disposed || my !== seq || !d?.success || model.isDisposed() || editor.getModel() !== model) return;

    const next = new Map<number, NavItem[]>();
    const add = (line: number, it: NavItem) => {
      if (line < 1 || line > model.getLineCount()) return;
      (next.get(line) ?? next.set(line, []).get(line)!).push(it);
    };
    for (const m of d.hierarchy ?? []) add(m.line, { kind: m.dir, label: m.label, targets: m.targets });
    for (const e of d.endpoints ?? []) add(e.line, { kind: 'route', label: `${e.method} ${e.path}`, route: e.path, targets: [] });

    if (colModel !== model) { collection?.clear?.(); collection = editor.createDecorationsCollection([]); colModel = model; }
    collection.set([...next.entries()].map(([line, list]) => {
      const up = list.some((i) => i.kind === 'up'), down = list.some((i) => i.kind === 'down');
      const cls = up && down ? 'jb-gn-both' : up ? 'jb-gn-up' : down ? 'jb-gn-down' : 'jb-gn-route';
      return {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `jb-gn ${cls} jb-gn-l-${line}`,
          ...(lane !== undefined ? { glyphMargin: { position: lane } } : {}),
          glyphMarginHoverMessage: {
            value: list.map((i) => (i.kind === 'route' ? `**${i.label}**` : `${i.label}: ${i.targets.slice(0, 5).map((t) => t.name).join(', ')}${i.targets.length > 5 ? ', …' : ''}`)).join('\n\n'),
          },
        },
      };
    }));
    items = next;
  };

  const schedule = (ms = 1200) => { clearTimeout(timer); timer = setTimeout(() => void refresh(), ms); };

  let lastNavTime = 0;
  const triggerNav = (x: number, y: number, list: NavItem[]) => {
    const now = Date.now();
    if (now - lastNavTime < 200) return;
    lastNavTime = now;
    if (list.length === 1 && list[0].targets.length === 1) {
      doJump(list[0].targets[0]);
    } else {
      showPopup(x, y, list, doJump);
    }
  };

  const getLineFromEl = (el: HTMLElement | null): number => {
    if (!el) return 0;
    const gn = el.closest?.('.jb-gn') as HTMLElement | null;
    if (!gn) return 0;
    const m = gn.className.match(/\bjb-gn-l-(\d+)\b/);
    return m ? parseInt(m[1], 10) : 0;
  };

  // 1. Monaco-level mouse down handler
  const mouseSub = editor.onMouseDown((e: any) => {
    if (!e.event.leftButton) return;
    const el = e.target?.element as HTMLElement | null;
    const gnEl = el ? (el.closest?.('.jb-gn') as HTMLElement | null) : null;
    const isRightLane = e.target?.detail?.glyphMarginLane === lane;
    if (!gnEl && !isRightLane) return;

    let line = getLineFromEl(gnEl) || e.target?.position?.lineNumber || 0;
    const list = line ? items.get(line) : undefined;
    if (!list?.length) return;

    e.event.preventDefault?.();
    e.event.stopPropagation?.();
    const x = e.event.posx || e.event.browserEvent?.clientX || 100;
    const y = e.event.posy || e.event.browserEvent?.clientY || 100;
    triggerNav(x, y, list);
  });

  // 2. DOM-level capture phase: prevents clicks on our icon from bubbling to breakpoint toggler
  const dom: HTMLElement | null = editor.getDomNode?.() ?? null;
  const onDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const el = e.target as HTMLElement | null;
    const gnEl = el ? (el.closest?.('.jb-gn') as HTMLElement | null) : null;
    if (!gnEl) return;
    let line = getLineFromEl(gnEl);
    if (!line) {
      line = editor.getTargetAtClientPoint(e.clientX, e.clientY)?.position?.lineNumber || 0;
    }
    const list = line ? items.get(line) : undefined;
    if (!list?.length) return;
    e.preventDefault();
    e.stopPropagation();
    triggerNav(e.clientX, e.clientY, list);
  };
  dom?.addEventListener('mousedown', onDown, true);

  const subs = [
    editor.onDidChangeModelContent(() => schedule()),
    editor.onDidChangeModel(() => { clear(); schedule(300); }),
  ];
  const onExternal = () => schedule(400);
  window.addEventListener('jetide:git-refresh', onExternal);
  window.addEventListener('jetide:fs-change', onExternal);
  schedule(700);

  return () => {
    disposed = true;
    clearTimeout(timer);
    dom?.removeEventListener('mousedown', onDown, true);
    mouseSub.dispose();
    subs.forEach((s) => s.dispose());
    window.removeEventListener('jetide:git-refresh', onExternal);
    window.removeEventListener('jetide:fs-change', onExternal);
    collection?.clear?.();
    document.getElementById('jb-gn-popup')?.remove();
  };
}
