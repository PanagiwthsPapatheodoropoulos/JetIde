import { Monaco } from '@monaco-editor/react';
import { Engine, MODEL_PATH, quoteIdent, TableInfo } from './sqlUtils';

// ----------------------------------------------------------------------------------------------------------------
// Monaco: SQL IntelliSense bound to THIS editor's model only
// ----------------------------------------------------------------------------------------------------------------
const SQL_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN',
  'INNER JOIN', 'FULL JOIN', 'CROSS JOIN', 'ON', 'USING', 'GROUP BY', 'HAVING', 'ORDER BY', 'ASC', 'DESC', 'LIMIT', 'OFFSET',
  'AND', 'OR', 'NOT', 'NULL', 'IS NULL', 'IS NOT NULL', 'IN', 'EXISTS', 'BETWEEN', 'LIKE', 'ILIKE', 'COUNT', 'SUM', 'AVG', 'MIN',
  'MAX', 'DISTINCT', 'AS', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'UNION', 'UNION ALL', 'WITH', 'EXPLAIN', 'RETURNING',
  'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'CREATE INDEX', 'PRIMARY KEY', 'FOREIGN KEY', 'REFERENCES',
];

const ALIAS_STOP = new Set(['where', 'on', 'set', 'join', 'left', 'right', 'inner', 'outer', 'cross', 'full', 'group', 'order', 'limit',
  'having', 'union', 'values', 'select', 'using', 'natural', 'offset', 'returning', 'as', 'from', 'and', 'or']);

const unquote = (s: string) => s.replace(/^["`[]|["`\]]$/g, '');

/** alias / table name (lowercase) -> table, for every table the query text refers to. */
export function referencedTables(text: string, tables: TableInfo[]): Map<string, TableInfo> {
  const out = new Map<string, TableInfo>();
  const re = /\b(?:from|join|update|into)\s+((?:"[^"]+"|`[^`]+`|[\w$]+)(?:\s*\.\s*(?:"[^"]+"|`[^`]+`|[\w$]+))?)(?:\s+(?:as\s+)?([A-Za-z_]\w*))?/gi;
  for (const m of text.matchAll(re)) {
    const ref = m[1].split('.').map((p) => unquote(p.trim())).join('.').toLowerCase();
    const t = tables.find((x) => { const n = x.name.toLowerCase(); return n === ref || n.endsWith('.' + ref); });
    if (!t) continue;
    out.set(t.name.toLowerCase(), t);
    out.set(ref, t);
    const alias = m[2]?.toLowerCase();
    if (alias && !ALIAS_STOP.has(alias)) out.set(alias, t);
  }
  return out;
}

export function registerSqlCompletions(monaco: Monaco, editor: any, getTables: () => TableInfo[], getEngine: () => Engine) {
  const K = monaco.languages.CompletionItemKind;
  const targetUri = editor?.getModel()?.uri.toString() || monaco.Uri.parse(MODEL_PATH).toString();

  return monaco.languages.registerCompletionItemProvider(['sql', '*'], {
    triggerCharacters: ['.', ' ', '(', ',', '\n'],
    provideCompletionItems(model, position) {
      if (model.uri.toString() !== targetUri && model !== editor?.getModel()) return { suggestions: [] };
      const tables = getTables();
      const engine = getEngine();
      const word = model.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
      const before = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: word.startColumn });
      const textBefore = model.getValueInRange({ startLineNumber: Math.max(1, position.lineNumber - 5), startColumn: 1, endLineNumber: position.lineNumber, endColumn: word.startColumn });
      const refs = referencedTables(model.getValue(), tables);
      const out: any[] = [];
      const shown = (name: string) => (engine === 'postgres' && name.startsWith('public.') ? name.slice(7) : name);

      // "alias." / "table." -> columns of exactly that table;  "schema." -> the tables of that schema
      const qual = /(?:([A-Za-z_][\w$]*)|["`\[]([^"`\]]+)["`\]])\s*\.$/.exec(before);
      if (qual) {
        const key = (qual[1] || qual[2] || '').toLowerCase();
        const t = refs.get(key) ?? tables.find((x) => x.name.toLowerCase() === key || x.name.toLowerCase() === `public.${key}`);
        if (t) {
          for (const c of t.columns) {
            out.push({ label: c.name, kind: K.Field, detail: c.type, documentation: `${t.name}.${c.name}`, insertText: quoteIdent(engine, c.name), sortText: '0_' + c.name, range });
          }
          return { suggestions: out };
        }
        const prefix = key + '.';
        for (const x of tables) {
          if (!x.name.toLowerCase().startsWith(prefix)) continue;
          const rest = x.name.slice(prefix.length);
          out.push({ label: rest, kind: K.Class, detail: `${x.type.toLowerCase()} · ${x.columns.length} cols`, insertText: quoteIdent(engine, rest), sortText: '0_' + rest, range });
        }
        return { suggestions: out };
      }

      const expectTable = /\b(?:from|join|into|update|table|truncate)\s+$/i.test(before) || /\b(?:from|join|into|update|table|truncate)\s+$/i.test(textBefore);
      if (expectTable) {
        for (const t of tables) {
          out.push({
            label: shown(t.name), kind: K.Class, detail: `${t.type.toLowerCase()} · ${t.columns.length} cols`,
            documentation: t.columns.length ? `Columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(', ')}` : '',
            insertText: quoteIdent(engine, shown(t.name)), sortText: '0_' + t.name, range,
          });
        }
        for (const kw of ['SELECT', '(SELECT']) {
          out.push({ label: kw, kind: K.Keyword, insertText: kw, sortText: '9_' + kw, range });
        }
        return { suggestions: out };
      }

      if (refs.size > 0) {
        for (const t of refs.values()) {
          for (const c of t.columns) {
            out.push({ label: c.name, kind: K.Field, detail: `${c.type} · ${t.name}`, insertText: quoteIdent(engine, c.name), sortText: '1_' + c.name, range });
          }
        }
      }

      for (const kw of SQL_KEYWORDS) out.push({ label: kw, kind: K.Keyword, insertText: kw, sortText: '2_' + kw, range });

      for (const t of tables) {
        out.push({
          label: shown(t.name), kind: K.Class, detail: `${t.type.toLowerCase()} · ${t.columns.length} cols`,
          documentation: t.columns.length ? `Columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(', ')}` : '',
          insertText: quoteIdent(engine, shown(t.name)), sortText: '3_' + t.name, range,
        });
      }

      if (refs.size === 0 && tables.length > 0) {
        const seen = new Set<string>();
        outer: for (const t of tables) {
          for (const c of t.columns) {
            const k = c.name.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            out.push({ label: c.name, kind: K.Field, detail: `${c.type} · ${t.name}`, insertText: quoteIdent(engine, c.name), sortText: '4_' + c.name, range });
            if (out.length > 2500) break outer;
          }
        }
      }
      return { suggestions: out };
    },
  });
}
