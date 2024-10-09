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
      [/\b(record)(\s+)([a-zA-Z_$][\w$]*)(?=\s*[(<])/, ['keyword', '', 'type.declaration']],

      // Annotations (@Data, @Builder, @NoArgsConstructor, etc.)
      [/@\s*[a-zA-Z_$][\w$]*/, 'annotation'],

      // Class / Interface / Record / Enum declarations
      [/\b(class|interface|enum)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword', '', 'type.declaration']],

      // Constructor / new invocations: new Foo(...) or new Foo<...>(...)
      [/\b(new)(\s+)([a-zA-Z_$][\w$]*)/, ['keyword', '', 'type']],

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

let isJavaSyntaxRegistered = false;

/**
 * Registers the enhanced Java syntax tokenizer with Monaco.
 */
export function registerEnhancedJavaSyntax(monaco: typeof Monaco): void {
  try {
    monaco.languages.setMonarchTokensProvider('java', javaMonarchDefinition);
    if (!isJavaSyntaxRegistered) {
      isJavaSyntaxRegistered = true;
      monaco.languages.onLanguage('java', () => {
        try {
          monaco.languages.setMonarchTokensProvider('java', javaMonarchDefinition);
        } catch {}
      });
    }
  } catch (err) {
    console.warn('Failed to register enhanced Java syntax', err);
  }
}
