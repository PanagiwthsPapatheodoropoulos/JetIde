/**
 * lspManager.ts
 *
 * Public coordinator & barrel for JetIDE's Universal LSP Manager (`server/lsp/*`).
 * Preserves the exact public API surface while delegating to single-responsibility modules.
 */

export {
  type LspCompletionItem,
  type LspCompletionResult,
  type LspHoverResult,
  type LspDefinitionResult,
  type LspSignatureResult,
  type LspCodeActionResult,
  type LspFormatResult,
  type LspDiagnostic,
  type LspStatus,
  type LspServerStatus,
  type LspDocSymbol,
  type LspWorkspaceSymbolItem,
  LspUnsupportedError,
  SEMANTIC_LEGEND,
} from './types';

export {
  onLspStatusChange,
  setLspIdleMinutes,
  setKeptWorkspaces,
} from './state';

export {
  LSP_LANGUAGES,
  lspEditorLanguages,
  lspLanguageAliases,
  lspCustomLanguages,
  isFolderTrusted,
  setFolderTrusted,
  routeLanguage,
  canonicalFsPath,
  filePathToUri,
  uriToFilePath,
  fsKey,
  findProjectRoot,
  findEslintRoot,
  findTailwindRoot,
  projectUsesTailwind,
} from './registry';

export { cancelServerRequest } from './jsonRpc';

export {
  findTsserverLibPath,
  resolveServerCommand,
  resolveServerCommandQuick,
} from './binaryResolution';

export { pruneStaleJdtlsData } from './configBuilders';

export {
  getFileDiagnostics,
  getCachedDiagnosticsSnapshot,
  onDiagnosticsChange,
} from './diagnostics';

export {
  isLspReady,
  isLspStarting,
  resetLspFailures,
  shutdownAllServers,
} from './lifecycle';

export {
  getLspServersStatus,
  warmupLspServer,
  detectWorkspaceLanguages,
  recentLanguages,
  noteLanguage,
  warmupWorkspace,
  notifyWatchedFiles,
  refreshDiskDocs,
  closeDocument,
  notifyDocumentSaved,
  pruneServersOutside,
  updateJavaProjectConfig,
  restartLanguageServers,
  restartAllLanguageServers,
  notifyWorkspaceChanged,
  reloadBuildProject,
} from './workspaceManager';

export {
  cachedDocText,
  cancelDocumentCompletion,
  refreshServerSettings,
  syncDocument,
  lspCompletion,
  lspSemanticTokens,
  lspResolveItem,
  lspHover,
  lspDefinition,
  lspSignature,
} from './featuresBasic';

export {
  lspCodeAction,
  lspCodeActionResolve,
  lspFormat,
  lspRename,
  lspReferences,
  lspSwitchSourceHeader,
  lspTailwindCompletions,
  lspTailwindColors,
  lspTriggerCharacters,
  lspWillRenameFiles,
  lspDocumentSymbols,
  javaDebugLaunchInfo,
  javaDebugAttachInfo,
  lspWorkspaceSymbols,
  lspRequest,
} from './featuresActions';
