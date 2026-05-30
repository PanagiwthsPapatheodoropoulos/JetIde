import type { ChangeBlock, ConflictSegment } from './typesAndMerge';

export function computeHunkReplacement(
  change: ChangeBlock,
  originalContent: string,
  model: any,
  M: any
): { range: any; text: string } {
  const origText = change.originalEndLineNumber > 0
    ? originalContent.replace(/\r\n/g, '\n').split('\n').slice(change.originalStartLineNumber - 1, change.originalEndLineNumber).join(model.getEOL())
    : '';
  const lineCount = model.getLineCount();
  const rawStart = change.modifiedStartLineNumber || 0;
  const modEnd = change.modifiedEndLineNumber || 0;

  if (modEnd === 0) {
    // lines exist only on the left: they go back AFTER line `rawStart` (Monaco reports the line before the gap)
    if (rawStart >= lineCount) {
      const col = model.getLineMaxColumn(lineCount);
      return {
        range: new M.Range(lineCount, col, lineCount, col),
        text: model.getEOL() + origText,
      };
    }
    return {
      range: new M.Range(rawStart + 1, 1, rawStart + 1, 1),
      text: origText + model.getEOL(),
    };
  }

  if (change.originalEndLineNumber === 0) {
    // lines exist only on the right: remove them INCLUDING their line break (no empty line left behind)
    const s = Math.max(1, rawStart);
    return {
      range: modEnd < lineCount
        ? new M.Range(s, 1, modEnd + 1, 1)
        : new M.Range(Math.max(1, s - 1), s > 1 ? model.getLineMaxColumn(s - 1) : 1, modEnd, model.getLineMaxColumn(modEnd)),
      text: '',
    };
  }

  const s = Math.max(1, rawStart);
  const e = Math.min(lineCount, modEnd);
  return {
    range: new M.Range(s, 1, e, model.getLineMaxColumn(e)),
    text: origText,
  };
}

export function computeConflictTargetLine(
  conflictSegments: ConflictSegment[],
  currentConflictIndex: number
): number {
  let lineAcc = 1;
  for (let i = 0; i < currentConflictIndex; i++) {
    const s = conflictSegments[i];
    if (s.t === 'text') lineAcc += s.lines?.length || 0;
    else if (s.choice === 'theirs') lineAcc += s.theirs?.length || 0;
    else if (s.choice === 'ours') lineAcc += s.ours?.length || 0;
    else if (s.choice === 'both') lineAcc += (s.ours?.length || 0) + (s.theirs?.length || 0);
    else lineAcc += s.ours?.length || 1;
  }
  return lineAcc;
}
