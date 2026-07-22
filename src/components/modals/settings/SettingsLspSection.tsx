import React from 'react';
import { RefreshCw } from 'lucide-react';
import { LSP_STATUS_UI } from '../../../utils/lspStatus';

interface SettingsLspSectionProps {
  lspServers: any[];
  isLoadingLsp: boolean;
  onRetryLsp: (restart?: boolean, clean?: boolean) => void;
  lspIdle: string;
  onLspIdleChange: (v: string) => void;
}

export const SettingsLspSection: React.FC<SettingsLspSectionProps> = ({
  lspServers,
  isLoadingLsp,
  onRetryLsp,
  lspIdle,
  onLspIdleChange,
}) => (
  <div className="space-y-4">
    <div className="flex items-center justify-between border-b border-jb-border pb-2">
      <div>
        <h3 className="text-[14px] font-semibold text-white">Language Servers (LSP) Engine</h3>
        <p className="text-[11.5px] text-jb-textDim mt-0.5">
          Dynamic background language servers provide real library autocompletions, compiler diagnostics, and imports.
        </p>
      </div>
      <div className="flex items-center gap-1.5">
        {([['Refresh', false, false], ['Restart', true, false], ['Clean restart', true, true]] as const).map(([label, restart, clean]) => (
          <button
            key={label}
            onClick={() => onRetryLsp(restart, clean)}
            disabled={isLoadingLsp}
            title={clean ? 'Restart and wipe the JDT.LS cache (use when Java stays broken)' : undefined}
            className="flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] bg-jb-bg hover:bg-jb-hover border border-jb-border rounded text-jb-text hover:text-white transition-colors"
          >
            {label === 'Refresh' && <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLsp ? 'animate-spin text-jb-blue' : ''}`} />}
            <span>{label}</span>
          </button>
        ))}
      </div>
    </div>

    <div className="border border-jb-border rounded-lg overflow-hidden bg-jb-bg/40">
      <table className="w-full text-left text-[12px]">
        <thead className="bg-jb-sidebar border-b border-jb-border text-jb-textDim text-[11px] uppercase font-semibold">
          <tr>
            <th className="px-3 py-2">Language</th>
            <th className="px-3 py-2">Server Engine</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2">Details</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-jb-border/60 font-mono text-[11.5px]">
          {lspServers.length === 0 ? (
            <tr>
              <td colSpan={4} className="px-4 py-6 text-center text-jb-textDim font-sans">
                {isLoadingLsp ? 'Scanning installed language servers...' : 'No server information available.'}
              </td>
            </tr>
          ) : (
            lspServers.map((s) => (
              <tr key={s.language} className="hover:bg-jb-hover/40 transition-colors">
                <td className="px-3 py-2.5 font-sans font-medium text-white capitalize">{s.language}</td>
                <td className="px-3 py-2.5 text-jb-text font-sans">{s.serverName}</td>
                <td className="px-3 py-2.5">
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] ${LSP_STATUS_UI[s.status as keyof typeof LSP_STATUS_UI]?.badge ?? ''}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${LSP_STATUS_UI[s.status as keyof typeof LSP_STATUS_UI]?.dot ?? ''}`} />
                    {LSP_STATUS_UI[s.status as keyof typeof LSP_STATUS_UI]?.label ?? s.status}
                  </span>
                </td>
                <td className="px-3 py-2.5 text-jb-textDim text-[11px] truncate max-w-[220px]" title={s.path || s.details || ''}>
                  {s.status === 'failed'
                    ? (s.details || 'Server failed')
                    : (s.details || s.path || (s.status === 'not_installed' ? 'Universal regex fallback active' : ''))}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>

    <div className="flex items-center gap-3 text-[12px]">
      <label className="text-jb-textDim">Put idle language servers to sleep after</label>
      <input type="number" min={0} value={lspIdle} onChange={(e) => onLspIdleChange(e.target.value)}
        className="w-16 bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none focus:border-jb-blue" />
      <span className="text-jb-textDim">minutes (0 = never). Java / Rust / C# / C++ wait 6× longer and never sleep while one of their files is open; TypeScript / Python / Go wait 2×. They wake on the next edit or window focus.</span>
    </div>

    <div className="p-3 bg-jb-bg/60 border border-jb-border rounded-lg text-[11.5px] text-jb-textDim space-y-1">
      <div className="font-semibold text-white">How Language Servers Work:</div>
      <p>
        Installed servers run as lightweight background processes and automatically index dependencies from <code className="text-jb-blue">pom.xml</code>, <code className="text-jb-blue">package.json</code>, <code className="text-jb-blue">Cargo.toml</code>, and <code className="text-jb-blue">go.mod</code>.
      </p>
      <p>
        If a server is not installed, JetIDE automatically uses its built-in universal symbol engine so your workflow is never interrupted.
      </p>
    </div>
  </div>
);
