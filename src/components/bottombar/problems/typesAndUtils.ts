import { TabItem } from '../../../types/ide';
import { getIdeMarkers, stripJsonc } from '../../../utils/diagnostics';
import { getCachedLspDiagnostics } from '../../../utils/monacoLspBridge';
import { tabStore } from '../../../store/tabStore';

export interface DiagnosticProblem {
  id: string;
  message: string;
  severity: 'error' | 'warning';
  fileName: string;
  filePath: string;
  line: number;
  col: number;
  source?: string;
  code?: string;
}

export interface FileProblemGroup {
  key: string;
  filePath: string;
  fileName: string;
  directoryPath: string;
  problems: DiagnosticProblem[];
  errorCount: number;
  warningCount: number;
}

export interface ContextMenuState {
  x: number;
  y: number;
  problem?: DiagnosticProblem;
  fileGroup?: FileProblemGroup;
}

export function normalizeFsPath(p: string): string {
  if (!p) return '';
  let clean = p.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:/.test(clean)) {
    clean = clean.slice(1);
  }
  return clean.toLowerCase();
}

export function parsePathInfo(filePath: string, fallbackFileName: string) {
  if (!filePath) {
    return { fileName: fallbackFileName || 'File', directoryPath: '' };
  }
  const isWindows = filePath.includes('\\') || /^[a-zA-Z]:/.test(filePath);
  const sep = isWindows ? '\\' : '/';
  const clean = filePath.replace(/\\/g, sep);
  const idx = clean.lastIndexOf(sep);
  if (idx >= 0) {
    return {
      fileName: clean.slice(idx + 1) || fallbackFileName,
      directoryPath: clean.slice(0, idx),
    };
  }
  return {
    fileName: fallbackFileName || clean,
    directoryPath: '',
  };
}

export function collectDiagnosticProblems(
  tabs: TabItem[],
  buildProblems: DiagnosticProblem[],
  workspacePath: string,
  jsonCache: Map<string, { text: string; err: any }>
): DiagnosticProblem[] {
  const list: DiagnosticProblem[] = [];
  const openNorm = new Set(tabs.map((t) => normalizeFsPath(t.path)));
  const wsNorm = normalizeFsPath(workspacePath).replace(/\/+$/, '');
  // only the open project (and files you opened explicitly) may show up here
  const inScope = (norm: string) => openNorm.has(norm) || !wsNorm || norm === wsNorm || norm.startsWith(wsNorm + '/');

  // 1. Monaco markers (computed by LSP / language workers)
  const markers = getIdeMarkers();
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    if (m.severity < 4) continue; // skip hints / info
    if (/early construction context|Flexible Constructor Bodies/i.test(m.message)) continue;
    const rawFsPath = m.resource?.fsPath || m.resource?.path || '';
    let cleanFsPath = rawFsPath.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
    if (/^\/[a-zA-Z]:/.test(cleanFsPath)) {
      cleanFsPath = cleanFsPath.slice(1);
    }
    const norm = normalizeFsPath(cleanFsPath);
    if (!inScope(norm)) continue;
    const matchingTab = tabs.find((t) => normalizeFsPath(t.path) === norm);
    const fileName = matchingTab?.name || cleanFsPath.split(/[\\/]/).filter(Boolean).pop() || 'File';
    const filePath = matchingTab?.path || (cleanFsPath
      ? (/^[a-zA-Z]:/.test(cleanFsPath) ? cleanFsPath.replace(/\//g, '\\') : '/' + cleanFsPath.replace(/^\/+/, ''))
      : '');

    list.push({
      id: `monaco-${i}-${m.startLineNumber}-${cleanFsPath}`,
      message: m.message,
      severity: m.severity === 8 ? 'error' : 'warning',
      fileName,
      filePath,
      line: m.startLineNumber,
      col: m.startColumn,
    });
  }

  // 1b. Workspace-wide: problems the language servers reported for files that are NOT open in a tab
  for (const { filePath, diagnostics } of getCachedLspDiagnostics()) {
    const norm = normalizeFsPath(filePath);
    if (openNorm.has(norm) || (wsNorm && !norm.startsWith(wsNorm + '/'))) continue;
    const info = parsePathInfo(filePath, '');
    diagnostics.forEach((d: any, i: number) => {
      if (d.severity !== 1 && d.severity !== 2) return;
      const msg = String(d.message ?? '');
      if (/early construction context|Flexible Constructor Bodies/i.test(msg)) return;
      list.push({
        id: `lsp-${norm}-${i}-${d.range?.start?.line}`,
        message: msg,
        severity: d.severity === 1 ? 'error' : 'warning',
        fileName: info.fileName,
        filePath,
        line: (d.range?.start?.line ?? 0) + 1,
        col: (d.range?.start?.character ?? 0) + 1,
        source: d.source,
      });
    });
  }

  // 2. Exact syntax validation across open tabs
  for (const tab of tabs) {
    if (tab.language !== 'json') continue;
    const text = tabStore.getContent(tab.id);
    if (!text) continue;

    const tabNorm = normalizeFsPath(tab.path);
    const lspAlreadyFlagged = list.some((p) => p.severity === 'error' && normalizeFsPath(p.filePath) === tabNorm);
    if (tab.language === 'json' && !lspAlreadyFlagged) {
      let cachedJson = jsonCache.get(tab.id);
      if (!cachedJson || cachedJson.text !== text) {
        let parseErr: any = null;
        try {
          JSON.parse(stripJsonc(text));
        } catch (err: any) {
          parseErr = err;
        }
        cachedJson = { text, err: parseErr };
        jsonCache.set(tab.id, cachedJson);
      }
      const e = cachedJson.err;
      if (e) {
        const lines = text.split('\n');
        let line = 1;
        let col = 1;
        const match = e.message.match(/position (\d+)/);
        if (match) {
          const pos = parseInt(match[1], 10);
          let count = 0;
          for (let i = 0; i < lines.length; i++) {
            if (count + lines[i].length >= pos) {
              line = i + 1;
              col = Math.max(1, pos - count);
              break;
            }
            count += lines[i].length + 1;
          }
        }
        list.push({
          id: `json-${tab.id}`,
          message: `JSON Parse Error: ${e.message}`,
          severity: 'error',
          fileName: tab.name,
          filePath: tab.path,
          line,
          col,
        });
      }
    }
  }

  // 3. Compiler / build output problems from runState
  for (const bp of buildProblems) {
    list.push(bp);
  }

  return list;
}
