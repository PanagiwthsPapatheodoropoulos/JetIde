export type { SymbolDefinition } from './symbolParser';
export { indexWorkspaceSymbols, resolveSymbolDefinition, resolveSymbolHover } from './definitionResolver';
export { listFilesAsync, searchWorkspaceFiles } from './workspaceSearch';

// ============================================================================
// SIGNATURE HELP (Parameter Hints for functions, methods & annotations)
// ============================================================================

export interface SignatureParamInfo {
  label: string;
  documentation?: string;
}

export interface SignatureHelpItem {
  label: string;
  documentation?: string;
  parameters: SignatureParamInfo[];
}

export interface SignatureHelpResponse {
  found: boolean;
  signatures: SignatureHelpItem[];
  activeSignature: number;
  activeParameter: number;
}
