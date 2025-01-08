import { waitForBackend } from './backend';
import { setIconTheme } from './iconTheme';
import { refreshInstalled } from '../theme/themeManager';

let disposables: Array<{ dispose(): void }> = [];
const LANG_MAP: Record<string, string> = {
  typescriptreact: 'typescript', javascriptreact: 'javascript', shellscript: 'shell', jsonc: 'json', bat: 'bat',
};

/** (Re)registers the snippets contributed by installed extensions as Monaco completion providers. */
export async function refreshExtensions(): Promise<void> {
  const monaco = (window as any).monaco;
  if (!monaco) return;
  disposables.forEach((d) => d.dispose());
  disposables = [];
  let groups: Array<{ language: string; items: any[] }> = [];
  try { groups = (await (await fetch('/api/ext/snippets')).json()).snippets || []; } catch { return; }
  const byLang = new Map<string, any[]>();
  for (const g of groups) {
    const lang = LANG_MAP[g.language] ?? g.language;
    byLang.set(lang, [...(byLang.get(lang) || []), ...g.items]);
  }
  for (const [lang, items] of byLang) {
    disposables.push(monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems(model: any, pos: any) {
        const w = model.getWordUntilPosition(pos);
        const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
        return {
          suggestions: items.flatMap((it) => it.prefix.map((p: string) => ({
            label: { label: p, description: it.description || it.name },
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: it.body,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            documentation: { value: '```\n' + it.body + '\n```' },
            filterText: p, sortText: '~' + p, range,
          }))),
        };
      },
    }));
  }
}

/** Call once after ANY install / uninstall: colour themes, snippets, then every open view (icon pickers, Extensions list...). */
export async function afterExtensionChange(): Promise<void> {
  await refreshInstalled();
  await refreshExtensions();
  window.dispatchEvent(new CustomEvent('jetide:extensions-changed'));
}

export async function initExtensions(): Promise<void> {
  await waitForBackend();
  let id: string | null = null;
  try { id = localStorage.getItem('jetide_icon_theme'); } catch {}
  if (id) await setIconTheme(id, false);
  await refreshExtensions();
}
