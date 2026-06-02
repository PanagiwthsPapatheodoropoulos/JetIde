export interface DiffViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  filePath: string | null;
  fileList?: string[];
  onNavigateFile?: (filePath: string) => void;
  repoPath?: string;
  refName?: string;
  /** When set, the right-hand side is this revision instead of the working copy (commit view: refName = "<hash>^", rightRef = "<hash>"). */
  rightRef?: string;
}

export interface ChangeBlock {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

export interface ConflictSegment {
  t: 'text' | 'c';
  lines?: string[];
  ours?: string[];
  theirs?: string[];
  oursLabel?: string;
  theirsLabel?: string;
  choice?: 'ours' | 'theirs' | 'both' | 'custom' | null;
  custom?: string;
}

/** Applies a single diff hunk from originalText into modifiedText. */
export function applyHunkToModified(
  originalText: string,
  modifiedText: string,
  change: ChangeBlock
): string {
  const isCrlf = modifiedText.includes('\r\n');
  const origNormalized = originalText.replace(/\r\n/g, '\n');
  const modNormalized = modifiedText.replace(/\r\n/g, '\n');

  const origLines = origNormalized.split('\n');
  const modLines = modNormalized.split('\n');

  const origStart = change.originalStartLineNumber;
  const origEnd = change.originalEndLineNumber;
  const modStart = change.modifiedStartLineNumber;
  const modEnd = change.modifiedEndLineNumber;

  const replacementLines: string[] =
    origEnd > 0 ? origLines.slice(origStart - 1, origEnd) : [];

  let newLines: string[];
  if (modEnd === 0) {
    const insertIdx = Math.min(modLines.length, Math.max(0, modStart));
    newLines = [
      ...modLines.slice(0, insertIdx),
      ...replacementLines,
      ...modLines.slice(insertIdx),
    ];
  } else {
    const startIdx = Math.max(0, modStart - 1);
    const endIdx = Math.min(modLines.length, modEnd);
    newLines = [
      ...modLines.slice(0, startIdx),
      ...replacementLines,
      ...modLines.slice(endIdx),
    ];
  }

  const result = newLines.join('\n');
  return isCrlf ? result.replace(/\n/g, '\r\n') : result;
}

/** Parses Git conflict markers (<<<<<<<, =======, >>>>>>>) into typed segments. */
export function parseConflictContent(src: string): ConflictSegment[] {
  const lines = src.split('\n');
  const out: ConflictSegment[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) out.push({ t: 'text', lines: buf });
    buf = [];
  };
  let i = 0;
  while (i < lines.length) {
    const m = /^<{7}(?: (.*?))?\r?$/.exec(lines[i]);
    if (!m) {
      buf.push(lines[i++]);
      continue;
    }
    const ours: string[] = [],
      theirs: string[] = [];
    let mode = 0,
      theirsLabel = 'theirs',
      closed = false,
      j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (/^\|{7}/.test(l)) {
        mode = 2; // diff3 base section: ignore
        continue;
      }
      if (/^={7}\r?$/.test(l)) {
        mode = 1;
        continue;
      }
      const e = /^>{7}(?: (.*?))?\r?$/.exec(l);
      if (e) {
        theirsLabel = e[1] || 'theirs';
        closed = true;
        break;
      }
      if (mode === 0) ours.push(l);
      else if (mode === 1) theirs.push(l);
    }
    if (!closed) {
      buf.push(lines[i++]);
      continue;
    }
    flush();
    out.push({
      t: 'c',
      ours,
      theirs,
      oursLabel: m[1] || 'HEAD (ours)',
      theirsLabel,
      choice: null,
      custom: '',
    });
    i = j + 1;
  }
  flush();
  return out;
}

export function buildMergedContent(segments: ConflictSegment[]): string {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.t === 'text') {
      if (seg.lines) parts.push(...seg.lines);
    } else {
      if (seg.choice === 'theirs') {
        if (seg.theirs) parts.push(...seg.theirs);
      } else if (seg.choice === 'ours') {
        if (seg.ours) parts.push(...seg.ours);
      } else if (seg.choice === 'both') {
        if (seg.ours) parts.push(...seg.ours);
        if (seg.theirs) parts.push(...seg.theirs);
      } else if (seg.choice === 'custom') {
        parts.push(seg.custom || '');
      } else {
        if (seg.ours) parts.push(...seg.ours);
      }
    }
  }
  return parts.join('\n');
}

export function formatRefName(r: string): string {
  if (!r) return 'HEAD';
  const clean = r.replace(/:$/, '').trim();
  const match = /^([0-9a-f]{7,40})(\^.*)?$/i.exec(clean);
  if (match) return `${match[1].slice(0, 7)}${match[2] || ''}`;
  return clean;
}
