/**
 * Event-driven diagnostics bridge (ZERO polling).
 *
 * Previously the StatusBar (1.2s), EditorTabs (1s) and ProblemsView (1.5s) each ran a
 * `setInterval` that scanned every Monaco marker plus every open buffer. That burned CPU
 * forever, even while the IDE was idle.
 *
 * Monaco already emits `onDidChangeMarkers` exactly when a marker set changes (it is
 * driven by the language workers / validators, not by polling). We install a single
 * listener when Monaco boots and fan the notification out to every subscribed component,
 * throttled to one microtask so N components still cause a single recomputation pass.
 */

export interface IIdeMarker {
  message: string;
  severity: number;
  resource?: { fsPath?: string; path?: string } | null;
  startLineNumber: number;
  startColumn: number;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let bridgeInstalled = false;
let notifyScheduled = false;

export function installDiagnosticsBridge(monaco: any): void {
  if (bridgeInstalled || !monaco?.editor?.onDidChangeMarkers) return;
  bridgeInstalled = true;

  monaco.editor.onDidChangeMarkers(() => notifyDiagnosticsChanged());
}

/** Also called when a language server reports problems for files that are not open (workspace-wide Problems list). */
export function notifyDiagnosticsChanged(): void {
  if (notifyScheduled) return;
  notifyScheduled = true;
  // Coalesce bursts of updates (e.g. typing fast) into a single render pass.
  queueMicrotask(() => {
    notifyScheduled = false;
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        /* a broken consumer must never break the bus */
      }
    });
  });
}

export function subscribeDiagnostics(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reads all Monaco markers. Cheap: pure in-memory lookup, no worker round-trip. */
export function getIdeMarkers(): IIdeMarker[] {
  const monaco = (window as any).monaco;
  if (!monaco?.editor?.getModelMarkers) return [];
  const markers = monaco.editor.getModelMarkers({});
  return Array.isArray(markers) ? (markers as IIdeMarker[]) : [];
}

export interface MarkerCounts {
  errors: number;
  warnings: number;
}

/** Counts errors/warnings, optionally scoped to a single file path (or file name). */
export function countMarkersForFile(filePath: string, fileName: string): MarkerCounts {
  const counts: MarkerCounts = { errors: 0, warnings: 0 };
  if (!filePath && !fileName) return counts;

  const norm = (p: string) => {
    if (!p) return '';
    let clean = p.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
    if (/^\/[a-zA-Z]:/.test(clean)) clean = clean.slice(1);
    return clean.toLowerCase();
  };
  const target = norm(filePath || '');
  const targetName = (fileName || '').toLowerCase();

  for (const marker of getIdeMarkers()) {
    const rawMarker = marker.resource?.fsPath || marker.resource?.path || '';
    if (!rawMarker) continue;
    const markerPath = norm(rawMarker);
    const matches = target ? markerPath === target : !!targetName && markerPath.endsWith('/' + targetName);

    if (!matches) continue;
    if (/early construction context|Flexible Constructor Bodies/i.test(marker.message)) continue;
    if (marker.severity === 8) counts.errors++;
    else if (marker.severity === 4) counts.warnings++;
  }

  return counts;
}

/** tsconfig.json / .eslintrc / settings.json legally contain comments and trailing commas. */
export function stripJsonc(text: string): string {
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    out += c;
    i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}


/**
 * Lightweight syntax sanity checks that work without any language server.
 * Only verified parsers (e.g. JSON.parse) are used to prevent false positives.
 */
let bufCache: { content: string; language: string; errors: number } | null = null;

export function countBufferProblems(content: string, language: string): MarkerCounts {
  const counts: MarkerCounts = { errors: 0, warnings: 0 };
  if (!content || language !== 'json') return counts;
  // StatusBar, EditorTabs and ProblemsView ask about the same buffer: parse it once
  if (!bufCache || bufCache.content !== content || bufCache.language !== language) {
    let errors = 0;
    try { JSON.parse(stripJsonc(content)); } catch { errors = 1; }
    bufCache = { content, language, errors };
  }
  counts.errors = bufCache.errors;
  return counts;
}
