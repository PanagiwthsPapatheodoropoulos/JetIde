import type * as Monaco from 'monaco-editor';

type Rule = Monaco.languages.IMonarchLanguageRule;
interface LangDef { id: string; extensions: string[]; tokens: Monaco.languages.IMonarchLanguage; config: Monaco.languages.LanguageConfiguration }

/** HTML-like single-file component: tags + attributes, <script> embeds TypeScript (a superset of JS), <style> embeds CSS. */
function markup(template: Rule[]): Monaco.languages.IMonarchLanguage {
  return {
    defaultToken: '',
    tokenizer: {
      root: [
        [/<!--/, 'comment', '@comment'],
        ...template,
        [/(<)(script)(?=[\s>])/, ['delimiter.html', { token: 'tag.html', next: '@scriptTag' }]],
        [/(<)(style)(?=[\s>])/, ['delimiter.html', { token: 'tag.html', next: '@styleTag' }]],
        [/(<\/?)([\w.:-]+)/, ['delimiter.html', 'tag.html']],
        [/\/?>/, 'delimiter.html'],
        [/[\w:@#.$-]+(?==)/, 'attribute.name.html'],
        [/=/, 'delimiter.html'],
        [/"[^"]*"|'[^']*'/, 'attribute.value.html'],
      ],
      comment: [[/-->/, 'comment', '@pop'], [/[^-]+/, 'comment'], [/./, 'comment']],
      scriptTag: [
        [/"[^"]*"|'[^']*'/, 'attribute.value.html'],
        [/[\w:-]+/, 'attribute.name.html'],
        [/=/, 'delimiter.html'],
        [/>/, { token: 'delimiter.html', next: '@scriptBody', nextEmbedded: 'typescript' }],
        [/[ \t\r\n]+/, ''],
        [/(<\/)(script\s*)(>)/, ['delimiter.html', 'tag.html', { token: 'delimiter.html', next: '@pop' }]],
      ],
      scriptBody: [[/<\/script/, { token: '@rematch', next: '@pop', nextEmbedded: '@pop' }], [/[^<]+/, ''], [/</, '']],
      styleTag: [
        [/"[^"]*"|'[^']*'/, 'attribute.value.html'],
        [/[\w:-]+/, 'attribute.name.html'],
        [/=/, 'delimiter.html'],
        [/>/, { token: 'delimiter.html', next: '@styleBody', nextEmbedded: 'text/css' }],
        [/[ \t\r\n]+/, ''],
        [/(<\/)(style\s*)(>)/, ['delimiter.html', 'tag.html', { token: 'delimiter.html', next: '@pop' }]],
      ],
      styleBody: [[/<\/style/, { token: '@rematch', next: '@pop', nextEmbedded: '@pop' }], [/[^<]+/, ''], [/</, '']],
    },
  };
}

const markupConfig: Monaco.languages.LanguageConfiguration = {
  comments: { blockComment: ['<!--', '-->'] },
  brackets: [['<!--', '-->'], ['<', '>'], ['{', '}'], ['(', ')']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '(', close: ')' }, { open: '"', close: '"' }, { open: "'", close: "'" }, { open: '<!--', close: '-->' }],
  surroundingPairs: [{ open: '"', close: '"' }, { open: "'", close: "'" }, { open: '{', close: '}' }, { open: '<', close: '>' }],
};

const DEFS: LangDef[] = [
  { id: 'svelte', extensions: ['.svelte'], config: markupConfig,
    tokens: markup([[/\{[#:/@]\w+/, 'keyword'], [/[{}]/, 'delimiter.bracket']]) },
  { id: 'vue', extensions: ['.vue'], config: markupConfig,
    tokens: markup([[/\{\{|\}\}/, 'delimiter.bracket']]) },
  { id: 'prisma', extensions: ['.prisma'],
    config: {
      comments: { lineComment: '//' },
      brackets: [['{', '}'], ['[', ']'], ['(', ')']],
      autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '(', close: ')' }, { open: '"', close: '"' }],
    },
    tokens: {
      defaultToken: '',
      keywords: ['model', 'enum', 'generator', 'datasource', 'type', 'view'],
      typeKeywords: ['String', 'Int', 'Boolean', 'DateTime', 'Float', 'Decimal', 'BigInt', 'Json', 'Bytes', 'Unsupported'],
      tokenizer: {
        root: [
          [/\/\/.*$/, 'comment'],
          [/@@?[A-Za-z_][\w.]*/, 'annotation'],
          [/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@typeKeywords': 'type', '@default': 'identifier' } }],
          [/"([^"\\]|\\.)*"/, 'string'],
          [/\d+(\.\d+)?/, 'number'],
          [/[{}()[\]]/, '@brackets'],
        ],
      },
    } as Monaco.languages.IMonarchLanguage },
];

/** Registers only what Monaco does not already know (an installed extension may provide the same language). */
export function registerExtraLanguages(monaco: typeof Monaco): void {
  const known = new Set(monaco.languages.getLanguages().map((l) => l.id));
  for (const d of DEFS) {
    if (known.has(d.id)) continue;
    monaco.languages.register({ id: d.id, extensions: d.extensions });
    monaco.languages.setMonarchTokensProvider(d.id, d.tokens);
    monaco.languages.setLanguageConfiguration(d.id, d.config);
  }
}
