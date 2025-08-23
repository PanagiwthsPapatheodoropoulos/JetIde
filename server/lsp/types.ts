import { ChildProcess } from 'child_process';
import { EXTRA_SERVERS } from './lspExtraServers';

// ==========================================
// 1. EXPORTED TYPES & CONSTANTS
// ==========================================

export interface LspCompletionItem {
  label: string;
  kind: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
  insertTextFormat?: number; // 1 = PlainText, 2 = Snippet
  sortText?: string;
  filterText?: string;
  additionalTextEdits?: Array<{
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    newText: string;
  }>;
  textEdit?: {
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    newText: string;
  };
  rawItem?: any;
  data?: any;
}

export interface LspCompletionResult {
  success: boolean;
  completions: LspCompletionItem[];
  isIncomplete?: boolean;
}

export interface LspHoverResult {
  found: boolean;
  signature?: string;
  doc?: string;
  markdown?: string;
}

export interface LspDefinitionResult {
  found: boolean;
  filePath?: string;
  line?: number;
  column?: number;
}

export interface LspSignatureResult {
  found: boolean;
  signatures: Array<{
    label: string;
    documentation?: string;
    parameters: Array<{ label: string | [number, number]; documentation?: string }>;
  }>;
  activeSignature: number;
  activeParameter: number;
}

export interface LspCodeActionResult {
  success: boolean;
  actions: Array<{
    title: string;
    kind?: string;
    isPreferred?: boolean;
    raw?: any;                 // unresolved action: the client resolves it only if the user picks it
    edit?: {
      changes?: Record<string, Array<{
        range: { start: { line: number; character: number }; end: { line: number; character: number } };
        newText: string;
      }>>;
    };
  }>;
}

export interface LspFormatResult {
  success: boolean;
  edits: Array<{
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
    newText: string;
  }>;
}

export interface LspDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity: number; // 1: Error, 2: Warning, 3: Info, 4: Hint
  message: string;
  source?: string;
  code?: string | number;
}

export type LspStatus =
  | 'running'
  | 'indexing'
  | 'starting'
  | 'installing'
  | 'available'
  | 'failed'
  | 'not_installed';

export interface LspServerStatus {
  language: string;
  serverName: string;
  status: LspStatus;
  path?: string;
  details?: string;
}

export interface LspDocSymbol {
  name: string;
  kind: number;
  line: number;
  endLine: number;
  detail?: string;
  depth: number;
}

export interface LspWorkspaceSymbolItem {
  name: string;
  kind: string;
  filePath: string;
  line: number;
  column: number;
}

export class LspUnsupportedError extends Error {
  constructor(m: string) { super(m); this.name = 'LspUnsupportedError'; }
}

// ==========================================
// 2. INTERNAL TYPES & SHARED CONSTANTS
// ==========================================

export interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  timer: ReturnType<typeof setTimeout>;
  method?: string;
  t0?: number;
}

export type LspSettings = Record<string, any>;

export interface ServerState {
  language: string;
  workspacePath: string;
  proc: ChildProcess;
  pendingRequests: Map<number, PendingRequest>;
  openedUris: Set<string>;
  docs: Map<string, { version: number; text: string; fromDisk?: boolean }>;
  msgId: number;
  buffer: Buffer;
  initialized: boolean;
  ready: boolean;            // project imported / services ready (language/status ServiceReady)
  progress?: string;         // human-readable progress (work-done progress / language/status message)
  stderrTail: string[];
  spawnedAt: number;
  lastUsed: number;
  usedLombok: boolean;
  progressTokens: Set<string | number>;
  settings?: LspSettings;
  initPromise?: Promise<boolean>;
  activeCompletionRequests?: Map<string, number>;
  dataDir?: string;
  cfgDir?: string;
  incremental?: boolean;     // server accepts range-based textDocument/didChange
  semanticLegend?: { tokenTypes: string[]; tokenModifiers: string[] };   // the server's own legend (remapped to SEMANTIC_LEGEND)
  editSink?: Array<Record<string, any[]>>;   // collects workspace/applyEdit sent while we run a code-action command
  capabilities?: any;                        // ServerCapabilities returned by `initialize`
  brokenMethods?: Set<string>;               // methods this server rejected at runtime: never asked again
}

export const IS_WIN = process.platform === 'win32';
export const REQUEST_TIMEOUT_MS = 20000;
// JDT.LS and other heavyweight servers can legitimately take longer to answer
// `initialize` on big projects (workspace import kicks off immediately).
export const INITIALIZE_TIMEOUT_MS = 120000;
export const RETRY_COOLDOWN_MS = 15000;

/** The ONE legend the editor understands. Every server's tokens are remapped onto it (single source of truth, fetched by the client). */
export const SEMANTIC_LEGEND = {
  tokenTypes: ['namespace', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'type', 'parameter', 'variable', 'property',
    'enumMember', 'event', 'function', 'method', 'macro', 'decorator', 'annotation', 'label'],
  tokenModifiers: ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'],
};

// server-specific names -> canonical names
export const SEMANTIC_ALIASES: Record<string, string> = {
  record: 'class', typeAlias: 'type', builtinType: 'type', union: 'type', trait: 'interface', lifetime: 'typeParameter',
  selfTypeKeyword: 'type', selfKeyword: 'variable', enumConstant: 'enumMember', constParameter: 'parameter',
  derive: 'decorator', attribute: 'decorator', unresolvedReference: 'variable',
};

export const CLIENT_CAPABILITIES = {
  textDocument: {
    semanticTokens: {
      dynamicRegistration: false,
      requests: { range: false, full: true },
      tokenTypes: SEMANTIC_LEGEND.tokenTypes,
      tokenModifiers: SEMANTIC_LEGEND.tokenModifiers,
      formats: ['relative'],
      overlappingTokenSupport: false,
      multilineTokenSupport: false,
    },
    synchronization: { dynamicRegistration: false, willSave: false, willSaveWaitUntil: false, didSave: true },
    completion: {
      dynamicRegistration: false,
      completionItem: {
        snippetSupport: true,
        commitCharactersSupport: true,
        documentationFormat: ['markdown', 'plaintext'],
        deprecatedSupport: true,
        preselectSupport: true,
        labelDetailsSupport: true,
        resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
      },
      contextSupport: true,
    },
    hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: {
      dynamicRegistration: false,
      signatureInformation: {
        documentationFormat: ['markdown', 'plaintext'],
        parameterInformation: { labelOffsetSupport: true },
      },
    },
    definition: { dynamicRegistration: false },
    implementation: { dynamicRegistration: false },
    typeDefinition: { dynamicRegistration: false },
    references: { dynamicRegistration: false },
    documentHighlight: { dynamicRegistration: false },
    foldingRange: { dynamicRegistration: false },
    selectionRange: { dynamicRegistration: false },
    documentLink: { dynamicRegistration: false },
    inlayHint: { dynamicRegistration: false },
    codeAction: {
      dynamicRegistration: false,
      codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'refactor.move', 'source', 'source.organizeImports', 'source.fixAll'] } },
      isPreferredSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ['edit'] },
    },
    formatting: { dynamicRegistration: false },
    rangeFormatting: { dynamicRegistration: false },
    colorProvider: { dynamicRegistration: false },
    rename: { dynamicRegistration: false },
    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
    publishDiagnostics: { relatedInformation: true },
  },
  workspace: {
    applyEdit: true,
    workspaceFolders: true,
    configuration: true,
    didChangeConfiguration: { dynamicRegistration: false },
    didChangeWatchedFiles: { dynamicRegistration: true },
    symbol: { dynamicRegistration: false },
    fileOperations: { dynamicRegistration: false, willRename: true },
  },
  window: { workDoneProgress: true },
};

export const HEAVY_LANGS = new Set(['java', 'kotlin', 'csharp', 'rust', 'cpp', 'swift', 'dart', 'typescript', 'python', 'go']);
export const COLD_START_LANGS = new Set(['java', 'kotlin', 'csharp', 'rust', 'cpp', 'swift', 'dart']);   // 20-45 s boots: sleep 6x later
export const MID_LANGS = new Set(['typescript', 'python', 'go', 'php', 'ruby', 'lua']);
for (const s of EXTRA_SERVERS) if (s.heavy) { HEAVY_LANGS.add(s.lang); MID_LANGS.add(s.lang); }

export const LSP_SYMBOL_KINDS: Record<number, string> = {
  1: 'file',
  2: 'module',
  3: 'namespace',
  4: 'package',
  5: 'class',
  6: 'method',
  7: 'property',
  8: 'field',
  9: 'constructor',
  10: 'enum',
  11: 'interface',
  12: 'function',
  13: 'variable',
  14: 'constant',
  15: 'string',
  16: 'number',
  17: 'boolean',
  18: 'array',
  19: 'object',
  20: 'key',
  21: 'null',
  22: 'enum-member',
  23: 'struct',
  24: 'event',
  25: 'operator',
  26: 'type',
};

export const GENERIC_LSP_METHODS = new Set([
  'textDocument/implementation',
  'textDocument/typeDefinition',
  'textDocument/documentHighlight',
  'textDocument/foldingRange',
  'textDocument/selectionRange',
  'textDocument/documentLink',
  'textDocument/inlayHint',
]);

/** LSP method -> the ServerCapabilities key the server must advertise before we may send it. */
export const METHOD_CAPABILITY: Record<string, string> = {
  'textDocument/implementation': 'implementationProvider',
  'textDocument/typeDefinition': 'typeDefinitionProvider',
  'textDocument/documentHighlight': 'documentHighlightProvider',
  'textDocument/foldingRange': 'foldingRangeProvider',
  'textDocument/selectionRange': 'selectionRangeProvider',
  'textDocument/documentLink': 'documentLinkProvider',
  'textDocument/inlayHint': 'inlayHintProvider',
};
