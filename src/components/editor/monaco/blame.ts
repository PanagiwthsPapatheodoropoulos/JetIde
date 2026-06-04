import { GitBlameLine } from '../../../types/ide';
import { resolveBlameForCurrentLine } from '../../../utils/blameSync';
import { readEffectiveSettings } from '../../../utils/editorSettings';

export function renderInlineBlameDecoration(
  editor: any,
  monacoInstance: any,
  lines: GitBlameLine[],
  blameBaseContent: string,
  blameUser: string,
  enabled: boolean
): void {
  if (!editor || !monacoInstance) return;
  const model = editor.getModel();
  if (!model || model.isDisposed()) return;

  // Models survive tab switches: never reuse a decoration collection across models.
  if (editor.__gitlens_model !== model) {
    editor.__gitlens_decorations?.clear?.();
    editor.__gitlens_decorations = null;
    editor.__gitlens_last = null;
    editor.__gitlens_model = model;
  }
  if (!editor.__gitlens_decorations && editor.createDecorationsCollection) {
    editor.__gitlens_decorations = editor.createDecorationsCollection([]);
  }
  const collection = editor.__gitlens_decorations;

  if (!enabled || !lines || lines.length === 0) { collection?.clear?.(); editor.__gitlens_last = null; return; }

  const pos = editor.getPosition();
  if (!pos) return;                 // transient: keep what is shown instead of flashing it away

  const line = pos.lineNumber;
  const blame = resolveBlameForCurrentLine(lines, blameBaseContent, model.getValue(), line);
  // edited / new lines have no blame yet: show the GitLens "uncommitted" text instead of nothing
  const uncommitted = !blame || blame.hash.startsWith('0000000');
  const text = uncommitted
    ? `    ${blameUser || 'You'}, now \u2022 Uncommitted changes`
    : `    ${blame!.author}, ${blame!.relativeTime} \u2022 ${blame!.summary}`;

  // Same line, same text, decoration still alive: re-setting it is exactly what made the text blink while typing.
  const last = editor.__gitlens_last;
  if (last && last.line === line && last.text === text && collection && collection.length > 0) return;

  const maxCol = model.getLineMaxColumn(line);
  editor.__gitlens_rendering = true;
  collection?.set([
    {
      // whole-line range that grows with typing: an empty range at the line end collapses/moves on every keystroke
      range: new monacoInstance.Range(line, 1, line, maxCol),
      options: {
        description: 'jetide-gitlens-inline-blame',
        isWholeLine: false,
        showIfCollapsed: true,
        stickiness: monacoInstance.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges,
        after: {
          content: text,
          inlineClassName: 'jetide-gitlens-inline-blame',
          cursorStops: monacoInstance.editor.InjectedTextCursorStops?.None ?? 1,
        },
      },
    },
  ]);
  editor.__gitlens_rendering = false;
  editor.__gitlens_last = { line, text };
}

export async function runEditorSaveActions(
  editor: any,
  monaco: any,
  tab: any,
  editorConfig: Record<string, string>
): Promise<void> {
  if (!editor || !monaco || !tab || tab.isReadOnly || tab.isDecompiled) return;
  const model = editor.getModel();
  if (!model || model.isDisposed()) return;

  const ec = editorConfig || {};
  const settings = readEffectiveSettings();
  const flag = (key: string, fallback: boolean) => (key in ec ? ec[key] === 'true' : fallback);   // an explicit "false" in .editorconfig wins
  const formatOnSave = settings.formatOnSave === true || ec['format_on_save'] === 'true';
  const trimTrailing = flag('trim_trailing_whitespace', settings.trimTrailingWhitespace === true);
  const insertFinalNewline = flag('insert_final_newline', settings.insertFinalNewline === true);

  if (trimTrailing) {
    editor.getAction('editor.action.trimTrailingWhitespace')?.run();
  }
  if (formatOnSave) {
    await editor.getAction('editor.action.formatDocument')?.run();
  }
  if (insertFinalNewline) {
    const text = model.getValue();
    if (text && !text.endsWith('\n') && !text.endsWith('\r\n')) {
      const eol = model.getEOL();
      const last = model.getLineCount();
      const col = model.getLineMaxColumn(last);
      model.pushEditOperations([], [{ range: new monaco.Range(last, col, last, col), text: eol }], () => null);
    }
  }
}
