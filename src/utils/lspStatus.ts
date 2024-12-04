export type LspStatusKind =
  | 'running' | 'indexing' | 'starting' | 'installing'
  | 'available' | 'failed' | 'not_installed';

export interface LspServerInfo {
  language: string;
  serverName: string;
  status: LspStatusKind;
  path?: string;
  details?: string;
}

export const LSP_BUSY: LspStatusKind[] = ['starting', 'indexing', 'installing'];

export const LSP_STATUS_UI: Record<LspStatusKind, { label: string; dot: string; badge: string }> = {
  running:       { label: 'Active',     dot: 'bg-jb-green animate-pulse', badge: 'bg-jb-green/20 text-jb-green' },
  indexing:      { label: 'Indexing',   dot: 'bg-jb-amber animate-pulse', badge: 'bg-jb-amber/20 text-jb-amber' },
  starting:      { label: 'Starting',   dot: 'bg-jb-amber animate-pulse', badge: 'bg-jb-amber/20 text-jb-amber' },
  installing:    { label: 'Installing', dot: 'bg-jb-blue animate-pulse',  badge: 'bg-jb-blue/20 text-jb-blue' },
  available:     { label: 'Idle',       dot: 'bg-jb-blue',                badge: 'bg-jb-blue/20 text-jb-blue' },
  failed:        { label: 'Failed',     dot: 'bg-jb-red',                 badge: 'bg-jb-red/20 text-jb-red' },
  not_installed: { label: 'Fallback',   dot: 'bg-jb-textDim/40',          badge: 'bg-jb-border/40 text-jb-textDim' },
};