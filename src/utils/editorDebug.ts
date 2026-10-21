import { debugStore, BpMeta } from '../store/debugStore';
import { debugClient } from './debugClient';
import { promptDialog } from './dialogs';

const norm = (p: string) => (p || '').replace(/\\/g, '/').toLowerCase();

let hoverProviderRegistered = false;

function registerDebugHover(monaco: any) {
  if (hoverProviderRegistered) return;
  hoverProviderRegistered = true;

  // Register a universal hover provider for debug evaluation
  monaco.languages.registerHoverProvider('*', {
    async provideHover(model: any, position: any) {
      const st = debugStore.get();
      if (st.status !== 'stopped') return null;

      // Check if cursor is on an identifier or expression
      const word = model.getWordAtPosition(position);
      if (!word || !word.word) return null;

      const expr = word.word;
      // Skip numeric literals or keywords
      if (/^\d+$/.test(expr)) return null;

      try {
        const res = await debugClient.evaluateAsync(expr, st.activeFrame, 'hover');
        if (res.result !== undefined) {
          return {
            range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
            contents: [
              { value: `**${expr}** = \`${res.result}\`` },
            ],
          };
        }
      } catch {}
      return null;
    },
  });
}

export async function editBreakpointModal(filePath: string, lineNumber: number) {
  const normPath = norm(filePath);
  const key = Object.keys(debugStore.get().breakpoints).find((k) => norm(k) === normPath) || filePath;
  const curMeta = debugStore.get().bpMeta[key]?.[lineNumber] || {};

  const cond = await promptDialog('Breakpoint condition (e.g. x > 5 or i === 10):', curMeta.condition || '', { title: 'Edit Breakpoint' });
  if (cond === null) return; // cancelled

  const logMsg = await promptDialog('Log message on hit (leave empty for regular break):', curMeta.logMessage || '', { title: 'Edit Breakpoint' });
  if (logMsg === null) return;

  const hit = await promptDialog('Hit count condition (e.g. ">= 5", "% 2 == 0"; leave empty for none):', curMeta.hitCondition || '', { title: 'Edit Breakpoint' });
  if (hit === null) return;

  const newMeta: BpMeta = {};
  if (cond.trim()) newMeta.condition = cond.trim();
  if (logMsg.trim()) newMeta.logMessage = logMsg.trim();
  if (hit.trim()) newMeta.hitCondition = hit.trim();

  // Ensure breakpoint is enabled on this line
  const curLines = debugStore.get().breakpoints[key] || [];
  if (!curLines.includes(lineNumber)) {
    debugClient.setBreakpointLines(key, [...curLines, lineNumber].sort((a, b) => a - b));
  }
  debugClient.setBreakpointMeta(key, lineNumber, Object.keys(newMeta).length > 0 ? newMeta : null);
}

export function attachEditorDebugging(editor: any, monaco: any, getTab: () => { path: string } | null | undefined): () => void {
  registerDebugHover(monaco);

  const bps = editor.createDecorationsCollection([]);
  const frameDeco = editor.createDecorationsCollection([]);
  const keyFor = (p: string) => Object.keys(debugStore.get().breakpoints).find((k) => norm(k) === norm(p));

  const render = () => {
    const tab = getTab();
    const model = editor.getModel();
    if (!tab || !model || model.isDisposed()) { bps.clear(); frameDeco.clear(); return; }
    const st = debugStore.get();
    const k = keyFor(tab.path);
    const lines = (k ? st.breakpoints[k] : []) || [];
    const metaMap = k ? (st.bpMeta[k] || {}) : {};
    const max = model.getLineCount();

    bps.set(lines.filter((l) => l >= 1 && l <= max).map((l) => {
      const meta = metaMap[l];
      const hasCond = Boolean(meta?.condition);
      const hasLog = Boolean(meta?.logMessage);
      let glyphClass = 'jb-breakpoint-glyph';
      if (hasCond) glyphClass += ' jb-breakpoint-cond';
      else if (hasLog) glyphClass += ' jb-breakpoint-log';

      let msg = 'Breakpoint (click to toggle, Shift+click to edit)';
      if (hasCond) msg = `Conditional Breakpoint: \`${meta.condition}\` (Shift+click to edit)`;
      else if (hasLog) msg = `Logpoint: "${meta.logMessage}" (Shift+click to edit)`;

      const bpLane = (monaco.editor as any).GlyphMarginLane?.Left;
      return {
        range: new monaco.Range(l, 1, l, 1),
        options: {
          glyphMarginClassName: glyphClass,
          glyphMarginHoverMessage: { value: msg },
          ...(bpLane !== undefined ? { glyphMargin: { position: bpLane } } : {}),
        },
      };
    }));

    const f = st.status === 'stopped' ? st.frames.find((x) => x.id === st.activeFrame) : null;
    if (f?.path && norm(f.path) === norm(tab.path) && f.line >= 1 && f.line <= max) {
      frameDeco.set([{ range: new monaco.Range(f.line, 1, f.line, 1), options: { isWholeLine: true, className: 'jb-debug-line', glyphMarginClassName: 'jb-debug-arrow' } }]);
    } else frameDeco.clear();
  };

  // breakpoints move with the text: write the decorations' real lines back to the store
  let timer: any;
  const syncBack = () => {
    const tab = getTab();
    const k = tab && keyFor(tab.path);
    if (!k) return;
    const ranges = bps.getRanges();
    const old = debugStore.get().breakpoints[k] || [];
    if (!ranges.length && !old.length) return;
    const lineMap: Array<{ oldLine: number; newLine: number }> = [];
    ranges.forEach((r: any, idx: number) => {
      if (old[idx] !== undefined) {
        lineMap.push({ oldLine: old[idx], newLine: r.startLineNumber });
      }
    });
    debugClient.moveBreakpoints(k, lineMap);
  };

  const toggle = (line: number) => {
    const tab = getTab();
    if (tab) debugClient.toggleBreakpoint(tab.path, line);
  };

  const editBp = (line: number) => {
    const tab = getTab();
    if (tab) editBreakpointModal(tab.path, line);
  };

  const onEdit = editor.onDidChangeModelContent(() => { clearTimeout(timer); timer = setTimeout(syncBack, 400); });
  const onModel = editor.onDidChangeModel(render);
  const onMouse = editor.onMouseDown((e: any) => {
    if (!e.event.leftButton) return;
    const isGlyph = e.target?.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN;
    const isLineNum = e.target?.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS;
    if (!isGlyph && !isLineNum) return;

    const el = e.target.element as HTMLElement | null;
    if (el?.closest?.('.jb-gn') || (el && /\bjb-gn\b/.test(el.className))) return;

    const line = e.target.position?.lineNumber ??
      editor.getTargetAtClientPoint(e.event.posx || e.event.browserEvent?.clientX, e.event.posy || e.event.browserEvent?.clientY)?.position?.lineNumber;
    if (!line) return;

    if (e.event.shiftKey || e.event.altKey) {
      editBp(line);
    } else {
      toggle(line);
    }
  });

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.F8, () => {
    const p = editor.getPosition();
    if (p) toggle(p.lineNumber);
  });

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.F8, () => {
    const p = editor.getPosition();
    if (p) editBp(p.lineNumber);
  });

  editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.F9, () => {
    const p = editor.getPosition();
    const tab = getTab();
    if (p && tab) debugClient.runToCursor(tab.path, p.lineNumber);
  });

  const unsub = debugStore.subscribe(render);
  setTimeout(render, 0);

  return () => {
    clearTimeout(timer);
    onEdit.dispose();
    onModel.dispose();
    onMouse.dispose();
    unsub();
    bps.clear();
    frameDeco.clear();
  };
}