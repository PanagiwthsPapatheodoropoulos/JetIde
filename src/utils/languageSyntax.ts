import type * as Monaco from 'monaco-editor';

/**
 * Keywords for Java (standard language keywords).
 */
const javaKeywords = [
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class',
  'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final',
  'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int',
  'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public',
  'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try',
  'void', 'volatile', 'while', 'var', 'true', 'false', 'null'
];

/**
 * Enhanced Monarch tokenizer for Java:
 * - Recognizes PascalCase identifiers as Type / Class (DTOs, Entities, Custom Types)
 * - Highlights annotations, method invocations, variables, constants, and keywords
 */
export const javaMonarchDefinition: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.java',
  keywords: javaKeywords,
  operators: [
    '=', '>', '<', '!', '~', '?', ':', '==', '<=', '>=', '!=',
    '&&', '||', '++', '--', '+', '-', '*', '/', '&', '|', '^',
    '%', '<<', '>>', '>>>', '+=', '-=', '*=', '/=', '&=', '|=',
    '^=', '%=', '<<=', '>>=', '>>>='
  ],
  symbols: /[=><!~?:&|+\-*\/\^%]+/,
  escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{1,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
  digits: /\d+(_+\d+)*/,
  octaldigits: /[0-7]+(_+[0-7]+)*/,
  binarydigits: /[0-1]+(_+[0-1]+)*/,
  hexdigits: /[0-9a-fA-F]+(_+[0-9a-fA-F]+)*/,

  tokenizer: {
    root: [
      // Whitespace
      { include: '@whitespace' },

      // contextual keywords: only keywords where the syntax says so (`var record = ...; record.id()` stays a variable)
      [/\bnon-sealed(?=\s)/, 'keyword'],
      [/\bsealed(?=\s+(?:(?:abstract|public|protected|private|static|final|strictfp)\s+)*(?:class|interface)\b)/, 'keyword'],
      [/\bpermits(?=\s+[A-Z])/, 'keyword'],
      [/\byield(?=\s+[^\s=.(),;])/, 'keyword'],
      [/\b(record)(\s+)([a-zA-Z_$][\w$]*)(?=\s*[(<])/, ['keyword.$1', '', 'type.declaration']],

      // Annotations (@Data, @Builder, @NoArgsConstructor, etc.)
      [/@\s*[a-zA-Z_$][\w$]*/, 'annotation'],

      // Class / Interface / Record / Enum declarations
      [/\b(class|interface|enum)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword.$1', '', 'type.declaration']],

      // Constructor / new invocations: new Foo(...) or new Foo<...>(...)
      [/\b(new)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword.$1', '', 'type']],

      // Method invocations (identifier followed by '(')
      [/([a-zA-Z_$][\w$]*)(?=\s*\()/, {
        cases: {
          '@keywords': 'keyword',
          '~[A-Z][\\w$]*': 'type',        // Constructor call e.g. ResponseCookie(...)
          '@default': 'function',         // Method call e.g. from(...), httpOnly(...)
        }
      }],

      // ALL_CAPS constants like SET_COOKIE, MAX_VALUE (with underscore or all uppercase >= 3 letters)
      [/\b[A-Z][A-Z0-9_]*_[A-Z0-9_]*\b/, 'constant'],
      [/\b[A-Z][A-Z0-9_]{2,}\b/, {
        cases: {
          '@default': 'constant',
        }
      }],

      // Identifiers, Types, and Variables
      [/[a-zA-Z_$][\w$]*/, {
        cases: {
          '@keywords': 'keyword.$0',
          '~[A-Z][\\w$]*': 'type',        // ANY PascalCase identifier is a Type/Class!
          '@default': 'variable',         // camelCase / lowercase identifier is a variable/field!
        }
      }],

      // Delimiters and operators
      [/[{}()\[\]]/, '@brackets'],
      [/[<>](?!@symbols)/, '@brackets'],
      [/@symbols/, {
        cases: {
          '@operators': 'delimiter',
          '@default': ''
        }
      }],

      // Numbers
      [/(@digits)[eE]([\-+]?(@digits))?[fFdD]?/, 'number.float'],
      [/(@digits)\.(@digits)([eE][\-+]?(@digits))?[fFdD]?/, 'number.float'],
      [/0[xX](@hexdigits)[Ll]?/, 'number.hex'],
      [/0(@octaldigits)[Ll]?/, 'number.octal'],
      [/0[bB](@binarydigits)[Ll]?/, 'number.binary'],
      [/(@digits)[fFdD]/, 'number.float'],
      [/(@digits)[lL]?/, 'number'],

      // Delimiter punctuation
      [/[;,.]/, 'delimiter'],

      // Strings
      [/"([^"\\]|\\.)*$/, 'string.invalid'],
      [/"""/, 'string', '@multistring'],
      [/"/, 'string', '@string'],

      // Character literals
      [/'[^\\']'/, 'string'],
      [/(')(@escapes)(')/, ['string', 'string.escape', 'string']],
      [/'/, 'string.invalid'],
    ],

    whitespace: [
      [/[ \t\r\n]+/, ''],
      [/\/\*\*(?!\/)/, 'comment.doc', '@javadoc'],
      [/\/\*/, 'comment', '@comment'],
      [/\/\/.*$/, 'comment'],
    ],

    comment: [
      [/[^\/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[\/*]/, 'comment'],
    ],

    javadoc: [
      [/@[a-zA-Z]*/, 'comment.doc.tag'],
      [/[^\/*@]+/, 'comment.doc'],
      [/\*\//, 'comment.doc', '@pop'],
      [/[\/*]/, 'comment.doc'],
    ],

    string: [
      [/[^\\"]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/"/, 'string', '@pop'],
    ],

    multistring: [
      [/[^\\"]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/"""/, 'string', '@pop'],
      [/./, 'string'],
    ],
  }
};

export const javaLanguageConfig: Monaco.languages.LanguageConfiguration = {
  comments: {
    lineComment: '//',
    blockComment: ['/*', '*/'],
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string'] },
    { open: "'", close: "'", notIn: ['string', 'comment'] },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '<', close: '>' },
  ],
  folding: {
    markers: {
      start: new RegExp('^\\s*//\\s*(?:(?:#?region\\b)|(?:<editor-fold\\b))'),
      end: new RegExp('^\\s*//\\s*(?:(?:#?endregion\\b)|(?:</editor-fold>))'),
    },
  },
  wordPattern: /(-?\d*\.\d\w*)|([^\`\~\!\#\%\^\&\*\(\)\-\=\+\[\{\]\}\\\|\;\:\'\"\,\.\<\>\/\?\s]+)/g,
  indentationRules: {
    increaseIndentPattern: /^.*\{[^}"']*$/,
    decreaseIndentPattern: /^(.*\*\/)?\s*\}/,
  },
  onEnterRules: [
    {
      beforeText: /^\s*.*\{\s*$/,
      afterText: /^\s*\}/,
      action: { indentAction: 2 /* IndentAction.IndentOutdent */ },
    },
    {
      beforeText: /^\s*\/\*\*(?!\/)([^\*]|\*(?!\/))*$/,
      afterText: /^\s*\*\/$/,
      action: { indentAction: 2 /* IndentAction.IndentOutdent */, appendText: ' * ' },
    },
    {
      beforeText: /^\s*\/\*\*(?!\/)([^\*]|\*(?!\/))*$/,
      action: { indentAction: 0 /* IndentAction.None */, appendText: ' * ' },
    },
    {
      beforeText: /^(\t|(\ \ ))*\ \*([^\*]|\*(?!\/))*$/,
      action: { indentAction: 0 /* IndentAction.None */, appendText: '* ' },
    },
    {
      beforeText: /^(\t|(\ \ ))*\ \*\/\s*$/,
      action: { indentAction: 0 /* IndentAction.None */, removeText: 1 },
    },
  ],
};

let isJavaSyntaxRegistered = false;
let isCppSyntaxRegistered = false;
let isTypeScriptSyntaxRegistered = false;

/**
 * Enhanced Monarch tokenizer for C and C++ (sources & headers .c, .cpp, .h, .hpp).
 */
export const cppMonarchDefinition: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.cpp',
  keywords: [
    'auto', 'break', 'case', 'catch', 'class', 'const', 'constexpr', 'consteval', 'constinit',
    'continue', 'decltype', 'default', 'delete', 'do', 'dynamic_cast', 'else', 'enum',
    'explicit', 'export', 'extern', 'false', 'for', 'friend', 'goto', 'if', 'inline',
    'mutable', 'namespace', 'new', 'noexcept', 'nullptr', 'operator', 'private', 'protected',
    'public', 'register', 'reinterpret_cast', 'return', 'sizeof', 'static', 'static_assert',
    'static_cast', 'struct', 'switch', 'template', 'this', 'thread_local', 'throw', 'true',
    'try', 'typedef', 'typeid', 'typename', 'union', 'using', 'virtual', 'volatile', 'while',
    'concept', 'requires', 'co_await', 'co_yield', 'co_return'
  ],
  types: [
    'bool', 'char', 'char8_t', 'char16_t', 'char32_t', 'double', 'float', 'int', 'long',
    'short', 'signed', 'unsigned', 'void', 'wchar_t', 'size_t', 'ssize_t', 'ptrdiff_t',
    'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t',
    'intptr_t', 'uintptr_t', 'string', 'wstring', 'vector', 'map', 'unordered_map', 'set',
    'unordered_set', 'unique_ptr', 'shared_ptr', 'weak_ptr', 'optional', 'variant', 'any',
    'pair', 'tuple', 'array', 'span', 'string_view'
  ],
  operators: [
    '=', '>', '<', '!', '~', '?', ':', '==', '<=', '>=', '!=', '&&', '||', '++', '--',
    '+', '-', '*', '/', '&', '|', '^', '%', '<<', '>>', '+=', '-=', '*=', '/=', '&=',
    '|=', '^=', '%=', '<<=', '>>=', '->', '->*', '.*', '::'
  ],
  symbols: /[=><!~?:&|+\-*\/\^%]+/,
  escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{1,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
  digits: /\d+(_+\d+)*/,
  hexdigits: /[0-9a-fA-F]+(_+[0-9a-fA-F]+)*/,
  tokenizer: {
    root: [
      { include: '@whitespace' },
      [/^(\s*#\s*include\s*)(<[^>]+>)/, ['keyword.directive', 'string.include']],
      [/^(\s*#\s*include\s*)("[^"]+")/, ['keyword.directive', 'string']],
      [/^(\s*#\s*)(define|undef|ifdef|ifndef|if|elif|else|endif|pragma|error|warning|line)\b/, ['keyword.directive', 'keyword.directive']],
      [/\b(class|struct|union|enum)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword.$1', '', 'type.declaration']],
      [/([a-zA-Z_$][\w$]*)(?=\s*::)/, 'namespace'],
      [/([a-zA-Z_$][\w$]*)(?=\s*\()/, {
        cases: {
          '@keywords': 'keyword',
          '@types': 'type',
          '~[A-Z][\\w$]*': 'type',
          '@default': 'function',
        }
      }],
      [/\b[A-Z][A-Z0-9_]{2,}\b/, 'constant'],
      [/[a-zA-Z_$][\w$]*/, {
        cases: {
          '@keywords': 'keyword',
          '@types': 'type',
          '~[A-Z][\\w$]*': 'type',
          '@default': 'variable',
        }
      }],
      [/::/, 'delimiter'],
      [/[{}()\[\]]/, '@brackets'],
      [/@symbols/, { cases: { '@operators': 'operator', '@default': '' } }],
      [/(@digits)\.(@digits)([eE][\-+]?(@digits))?[fFdD]?/, 'number.float'],
      [/0[xX](@hexdigits)[uUlL]*/, 'number.hex'],
      [/0[bB][01_]+[uUlL]*/, 'number.binary'],
      [/(@digits)[uUlL]*/, 'number'],
      [/"([^"\\]|\\.)*$/, 'string.invalid'],
      [/"/, 'string', '@string'],
      [/'[^\\']'/, 'string'],
      [/(')(@escapes)(')/, ['string', 'string.escape', 'string']],
      [/'/, 'string.invalid'],
    ],
    whitespace: [
      [/[ \t\r\n]+/, ''],
      [/\/\*/, 'comment', '@comment'],
      [/\/\/.*$/, 'comment'],
    ],
    comment: [
      [/[^\/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[\/*]/, 'comment'],
    ],
    string: [
      [/[^\\"]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/"/, 'string', '@pop'],
    ],
  }
};

/**
 * Enhanced Monarch tokenizer for TypeScript.
 */
export const typeScriptMonarchDefinition: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.ts',
  keywords: [
    'abstract', 'any', 'as', 'asserts', 'async', 'await', 'boolean', 'break', 'case', 'catch',
    'class', 'const', 'constructor', 'continue', 'debugger', 'declare', 'default', 'delete',
    'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
    'get', 'if', 'implements', 'import', 'in', 'infer', 'instanceof', 'interface', 'intrinsic',
    'is', 'keyof', 'let', 'module', 'namespace', 'never', 'new', 'null', 'number', 'object',
    'of', 'override', 'package', 'private', 'protected', 'public', 'readonly', 'require',
    'return', 'satisfies', 'set', 'static', 'string', 'super', 'switch', 'symbol', 'this',
    'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'unique', 'unknown', 'var', 'void',
    'while', 'with', 'yield'
  ],
  utilityTypes: [
    'Partial', 'Required', 'Readonly', 'Record', 'Pick', 'Omit', 'Exclude', 'Extract',
    'NonNullable', 'Parameters', 'ConstructorParameters', 'ReturnType', 'InstanceType',
    'Uppercase', 'Lowercase', 'Capitalize', 'Uncapitalize', 'Promise', 'Awaited', 'Array',
    'Map', 'Set', 'WeakMap', 'WeakSet', 'PromiseLike'
  ],
  operators: [
    '<=', '>=', '==', '!=', '===', '!==', '=>', '+', '-', '**', '*', '/', '%', '++', '--',
    '<<', '</', '>>', '>>>', '&', '|', '^', '!', '~', '&&', '||', '??', '?', ':', '=',
    '+=', '-=', '*=', '**=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^=', '??='
  ],
  symbols: /[=><!~?:&|+\-*\/\^%]+/,
  escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{1,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
  digits: /\d+(_+\d+)*/,
  hexdigits: /[0-9a-fA-F]+(_+[0-9a-fA-F]+)*/,
  tokenizer: {
    root: [
      { include: '@whitespace' },
      [/@[a-zA-Z_$][\w$]*/, 'decorator'],
      [/\b(type|interface|enum)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword.$1', '', 'type.declaration']],
      [/\b(class)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword.$1', '', 'type.declaration']],
      [/\b(new)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword.$1', '', 'type']],
      [/([a-zA-Z_$][\w$]*)(?=\s*\()/, {
        cases: {
          '@keywords': 'keyword',
          '@utilityTypes': 'type',
          '~[A-Z][\\w$]*': 'type',
          '@default': 'function',
        }
      }],
      [/\b[A-Z][A-Z0-9_]{2,}\b/, 'constant'],
      [/[a-zA-Z_$][\w$]*/, {
        cases: {
          '@keywords': 'keyword',
          '@utilityTypes': 'type',
          '~[A-Z][\\w$]*': 'type',
          '@default': 'variable',
        }
      }],
      [/[{}()\[\]]/, '@brackets'],
      [/@symbols/, { cases: { '@operators': 'operator', '@default': '' } }],
      [/(@digits)\.(@digits)([eE][\-+]?(@digits))?/, 'number.float'],
      [/0[xX](@hexdigits)/, 'number.hex'],
      [/(@digits)/, 'number'],
      [/"([^"\\]|\\.)*$/, 'string.invalid'],
      [/'([^'\\]|\\.)*$/, 'string.invalid'],
      [/"/, 'string', '@string_double'],
      [/'/, 'string', '@string_single'],
      [/`/, 'string', '@string_backtick'],
    ],
    whitespace: [
      [/[ \t\r\n]+/, ''],
      [/\/\*/, 'comment', '@comment'],
      [/\/\/.*$/, 'comment'],
    ],
    comment: [
      [/[^\/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[\/*]/, 'comment'],
    ],
    string_double: [
      [/[^\\"]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/"/, 'string', '@pop'],
    ],
    string_single: [
      [/[^\\']+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/'/, 'string', '@pop'],
    ],
    string_backtick: [
      [/\$\{/, { token: 'delimiter.bracket', next: '@bracketCounting' }],
      [/[^\\`$]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/`/, 'string', '@pop'],
    ],
    bracketCounting: [
      [/\{/, 'delimiter.bracket', '@bracketCounting'],
      [/\}/, 'delimiter.bracket', '@pop'],
      { include: 'root' },
    ],
  }
};

/**
 * Registers the enhanced C/C++ syntax tokenizer with Monaco for .c, .cpp, .h, .hpp.
 */
export function registerEnhancedCppSyntax(monaco: typeof Monaco): void {
  try {
    for (const lang of ['cpp', 'c']) {
      monaco.languages.setMonarchTokensProvider(lang, cppMonarchDefinition);
    }
    if (!isCppSyntaxRegistered) {
      isCppSyntaxRegistered = true;
      monaco.languages.onLanguage('cpp', () => {
        try { monaco.languages.setMonarchTokensProvider('cpp', cppMonarchDefinition); } catch {}
      });
      monaco.languages.onLanguage('c', () => {
        try { monaco.languages.setMonarchTokensProvider('c', cppMonarchDefinition); } catch {}
      });
    }
  } catch (err) {
    console.warn('Failed to register enhanced C/C++ syntax', err);
  }
}

/**
 * Registers the enhanced TypeScript syntax tokenizer with Monaco.
 */
export function registerEnhancedTypeScriptSyntax(monaco: typeof Monaco): void {
  try {
    for (const lang of ['typescript', 'typescriptreact']) {
      monaco.languages.setMonarchTokensProvider(lang, typeScriptMonarchDefinition);
    }
    if (!isTypeScriptSyntaxRegistered) {
      isTypeScriptSyntaxRegistered = true;
      monaco.languages.onLanguage('typescript', () => {
        try { monaco.languages.setMonarchTokensProvider('typescript', typeScriptMonarchDefinition); } catch {}
      });
      monaco.languages.onLanguage('typescriptreact', () => {
        try { monaco.languages.setMonarchTokensProvider('typescriptreact', typeScriptMonarchDefinition); } catch {}
      });
    }
  } catch (err) {
    console.warn('Failed to register enhanced TypeScript syntax', err);
  }
}

/**
 * Registers the enhanced Java syntax tokenizer and language configuration with Monaco.
 */
export function registerEnhancedJavaSyntax(monaco: typeof Monaco): void {
  try {
    monaco.languages.setMonarchTokensProvider('java', javaMonarchDefinition);
    monaco.languages.setLanguageConfiguration('java', javaLanguageConfig);
    monaco.languages.setLanguageConfiguration('kotlin', javaLanguageConfig);
    if (!isJavaSyntaxRegistered) {
      isJavaSyntaxRegistered = true;
      monaco.languages.onLanguage('java', () => {
        try {
          monaco.languages.setMonarchTokensProvider('java', javaMonarchDefinition);
          monaco.languages.setLanguageConfiguration('java', javaLanguageConfig);
        } catch {}
      });
      monaco.languages.onLanguage('kotlin', () => {
        try {
          monaco.languages.setLanguageConfiguration('kotlin', javaLanguageConfig);
        } catch {}
      });
    }
  } catch (err) {
    console.warn('Failed to register enhanced Java syntax', err);
  }
}
