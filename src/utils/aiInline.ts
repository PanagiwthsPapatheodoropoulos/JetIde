import type * as Monaco from 'monaco-editor';
import { promptDialog } from './dialogs';
import { ideActions } from '../store/ideStore';
import { isSensitivePath } from './sensitive';

export const aiInlineEnabled = (): boolean => { try { return localStorage.getItem('jetide_ai_inline') === '1'; } catch { return false; } };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let registered = false;

/** Copilot-style multi-line ghost text. Off until enabled in the AI tab settings. */
export function registerAiInline(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;
  monaco.languages.registerInlineCompletionsProvider('*', {
    async provideInlineCompletions(model: Monaco.editor.ITextModel, position: Monaco.Position, _ctx: any, token: Monaco.CancellationToken) {
      const none = { items: [] as any[] };
      if (!aiInlineEnabled() || model.getValueLength() > 400_000) return none;
      if (isSensitivePath(model.uri.fsPath || model.uri.path)) return none;
      await sleep(350);                                           // debounce: a newer keystroke cancels this one
      if (token.isCancellationRequested) return none;
      const lineSuffix = model.getLineContent(position.lineNumber).slice(position.column - 1);
      if (lineSuffix.trim() && !/^[)\]}'"`;,\s]*$/.test(lineSuffix)) return none;
      const lastLine = Math.min(model.getLineCount(), position.lineNumber + 60);
      const prefix = model.getValueInRange({ startLineNumber: Math.max(1, position.lineNumber - 150), startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
      const suffix = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: position.column, endLineNumber: lastLine, endColumn: model.getLineMaxColumn(lastLine) });
      const ac = new AbortController();
      token.onCancellationRequested(() => ac.abort());
      try {
        const r = await fetch('/api/ai/complete', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
          body: JSON.stringify({ prefix, suffix, language: model.getLanguageId() }),
        });
        const d = await r.json();
        if (!d.success || !String(d.text || '').trim() || token.isCancellationRequested) return none;
        let text = String(d.text || '');
        const nextChar = lineSuffix.charAt(0);
        if (nextChar && ['>', '"', "'", '`', ')', ']', '}'].includes(nextChar) && text.endsWith(nextChar)) {
          text = text.slice(0, -1);
        }
        return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
      } catch { return none; }
    },
    freeInlineCompletions() {},
    disposeInlineCompletions() {},
  } as any);
}

/** Ctrl+Alt+I: rewrite the selection (or the current line) from a natural-language instruction. One Ctrl+Z undoes it. */
export async function aiEditSelection(ed: any, monaco: typeof Monaco): Promise<void> {
  const model = ed.getModel();
  if (!model) return;
  let sel = ed.getSelection();
  if (!sel) return;
  if (sel.isEmpty()) sel = new monaco.Selection(sel.positionLineNumber, 1, sel.positionLineNumber, model.getLineMaxColumn(sel.positionLineNumber));
  const instruction = await promptDialog('AI edit: what should change?', '');
  if (!instruction?.trim()) return;
  ideActions.notify('AI is editing…');
  const version = model.getVersionId();
  const prefix = model.getValueInRange({ startLineNumber: Math.max(1, sel.startLineNumber - 60), startColumn: 1, endLineNumber: sel.startLineNumber, endColumn: sel.startColumn });
  const lastLine = Math.min(model.getLineCount(), sel.endLineNumber + 30);
  const suffix = model.getValueInRange({ startLineNumber: sel.endLineNumber, startColumn: sel.endColumn, endLineNumber: lastLine, endColumn: model.getLineMaxColumn(lastLine) });
  try {
    const r = await fetch('/api/ai/complete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction, selection: model.getValueInRange(sel), prefix, suffix, language: model.getLanguageId() }),
    });
    const d = await r.json();
    if (!d.success) throw new Error(d.error || 'AI request failed');
    if (model.getVersionId() !== version) { ideActions.notify('✗ The text changed meanwhile: AI edit discarded'); return; }
    ed.pushUndoStop();
    ed.executeEdits('jetide-ai', [{ range: sel, text: d.text }]);
    ed.pushUndoStop();
    ideActions.notify('AI edit applied (Ctrl+Z to undo)');
  } catch (e: any) { ideActions.notify(`✗ ${e?.message ?? e}`); }
}
