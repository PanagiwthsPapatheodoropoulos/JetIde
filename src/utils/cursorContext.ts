import type * as Monaco from 'monaco-editor';

export interface SyntaxContext {
  insideString: boolean;
  insideComment: boolean;
  insideTemplateInterpolation: boolean;
  stringPrefix: string;
  isPathString: boolean;
  isClassNameString: boolean;
}

const NONE: SyntaxContext = {
  insideString: false, insideComment: false, insideTemplateInterpolation: false,
  stringPrefix: '', isPathString: false, isClassNameString: false,
};
const WINDOW_LINES = 120;
const last = { uri: '', version: -1, line: -1, col: -1, ctx: NONE };

/** String / comment detection from the same tokenizer Monaco paints with: correct for every language. */
export function cursorContext(
  monaco: typeof Monaco, model: Monaco.editor.ITextModel, position: Monaco.Position
): SyntaxContext {
  const uri = model.uri.toString();
  const version = model.getVersionId();
  if (last.uri === uri && last.version === version && last.line === position.lineNumber && last.col === position.column) return last.ctx;
  const ctx = compute(monaco, model, position);
  last.uri = uri; last.version = version; last.line = position.lineNumber; last.col = position.column; last.ctx = ctx;
  return ctx;
}

function compute(monaco: typeof Monaco, model: Monaco.editor.ITextModel, position: Monaco.Position): SyntaxContext {
  try {
    const startLine = Math.max(1, position.lineNumber - WINDOW_LINES);
    const text = model.getValueInRange({
      startLineNumber: startLine, startColumn: 1,
      endLineNumber: position.lineNumber, endColumn: model.getLineMaxColumn(position.lineNumber),
    });
    const rows = monaco.editor.tokenize(text, model.getLanguageId());
    const tokens = (rows[rows.length - 1] as any)?.tokens ?? rows[rows.length - 1] ?? [];
    const lineText = model.getLineContent(position.lineNumber);
    const col = position.column - 1;                       // chars before the cursor
    let idx = -1;
    for (let i = 0; i < tokens.length; i++) {
      const from = tokens[i].offset;
      const to = i + 1 < tokens.length ? tokens[i + 1].offset : lineText.length;
      if (col - 1 >= from && col - 1 < to) { idx = i; break; }   // token holding the char BEFORE the cursor
    }
    if (idx < 0) return NONE;

    const from = tokens[idx].offset;
    const to = idx + 1 < tokens.length ? tokens[idx + 1].offset : lineText.length;
    const type = tokens[idx].type.toLowerCase();
    const tokText = lineText.slice(from, to);

    let isComment = type.includes('comment');
    let isString = (type.includes('string') || type.includes('attribute.value')) && !type.includes('regexp');

    // cursor right AFTER the closing delimiter is not "inside"
    if (isString && col === to && tokText.length > 1) {
      const q = tokText[0];
      if ((q === '"' || q === "'" || q === '`') && tokText[tokText.length - 1] === q && tokText[tokText.length - 2] !== '\\') isString = false;
      if (q === '<' && tokText[tokText.length - 1] === '>') isString = false;
    }
    if (isComment && col === to && /(?:\*\/|-->)$/.test(tokText)) isComment = false;

    if (!isString) return { ...NONE, insideComment: isComment };

    const isInclude = /^\s*#\s*(?:include|import)\b/.test(lineText);
    const quoteLen = /^["'`<]/.test(tokText) ? 1 : 0;
    const stringPrefix = lineText.slice(from + quoteLen, col);
    const before = lineText.slice(0, from).trimEnd();
    return {
      insideString: true, insideComment: false, insideTemplateInterpolation: false,
      stringPrefix,
      isPathString: isInclude || /^(\.{1,2}[\\/]|[\\/]|~[\\/])/.test(stringPrefix.trim()),
      isClassNameString:
        /(?:className|class)\s*=\s*\{?$/i.test(before) ||
        /(?:clsx|cn|cva|twMerge|classNames)\s*\((?:[^()]*,)?\s*$/i.test(before),
    };
  } catch {
    return NONE;
  }
}
