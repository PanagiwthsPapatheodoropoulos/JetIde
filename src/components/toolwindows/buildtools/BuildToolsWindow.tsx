import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Play, RefreshCw } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { EndpointsSection } from './EndpointsSection';

interface Maven { dir: string; rel: string; artifactId: string; packaging: string; command: string; modules: string[]; plugins: Array<{ artifactId: string; prefix: string }>; deps: Array<{ group: string; artifact: string; version: string; scope: string }> }
interface CargoPkg { name: string; version: string; manifest: string; targets: Array<{ name: string; kind: string }>; deps: Array<{ name: string; req: string; kind: string }> }
interface CargoRoot { dir: string; packages?: CargoPkg[]; error?: string }
interface GoMod { dir: string; module: string; goVersion: string; requires: Array<{ path: string; version: string; indirect: boolean }>; packages: Array<{ importPath: string; name: string; rel: string }>; error?: string }
interface Gradle { dir: string; rel: string; name: string; command: string; plugins: string[]; tasks: string[]; modules: string[]; deps: Array<{ scope: string; group: string; artifact: string; version: string }> }
interface CMakeProject { dir: string; type: 'cmake' | 'make'; file: string; name: string; targets: string[]; hasBuildDir: boolean }
interface DotnetProject { dir: string; file: string; name: string; targetFramework: string; isExecutable: boolean }
interface ToolchainItem { id: string; name: string; category: string; binary: string; path: string; version: string; available: boolean }
interface Data { phases: string[]; maven: Maven[]; gradle?: Gradle[]; cargo: CargoRoot[]; go: GoMod[]; cmake?: CMakeProject[]; dotnet?: DotnetProject[]; toolchains?: ToolchainItem[] }

const Row: React.FC<{ label: string; hint?: string; depth: number; onRun?: () => void; onToggle?: () => void; open?: boolean }> = ({ label, hint, depth, onRun, onToggle, open }) => (
  <div style={{ paddingLeft: 8 + depth * 14 }} onClick={onToggle} className={`group flex items-center gap-1.5 py-[3px] pr-2 text-[12px] hover:bg-jb-hover ${onToggle ? 'cursor-pointer' : 'cursor-default'}`}>
    {onToggle ? (open ? <ChevronDown className="w-3 h-3 text-jb-textDim shrink-0" /> : <ChevronRight className="w-3 h-3 text-jb-textDim shrink-0" />) : <span className="w-3 shrink-0" />}
    <span className="truncate flex-1 text-jb-text">{label}</span>
    {hint && <span className="text-[10.5px] text-jb-textDim truncate max-w-[40%]">{hint}</span>}
    {onRun && <button title="Run" onClick={(e) => { e.stopPropagation(); onRun(); }} className="opacity-0 group-hover:opacity-100 text-jb-green"><Play className="w-3 h-3 fill-current" /></button>}
  </div>
);
const Title: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="px-3 pt-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-jb-textDim">{children}</div>;
const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

export const BuildToolsWindow: React.FC = () => {
  const { workspacePath, executeRun } = useIDE();
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const load = useCallback(() => {
    if (!workspacePath) return;
    setLoading(true);
    fetch(`/api/dev/build/projects?path=${encodeURIComponent(workspacePath)}`).then((r) => r.json())
      .then((d) => setData(d.success ? d : null)).catch(() => setData(null)).finally(() => setLoading(false));
  }, [workspacePath]);
  useEffect(() => {
    load();
    window.addEventListener('jetide:backend-up', load);
    window.addEventListener('jetide:build-reloaded', load);
    return () => {
      window.removeEventListener('jetide:backend-up', load);
      window.removeEventListener('jetide:build-reloaded', load);
    };
  }, [load]);

  const run = (name: string, command: string, args: string[], cwd: string) => void executeRun({ name, command, args, cwd });
  const isOpen = (k: string, def = false) => open[k] ?? def;
  const toggle = (k: string, def = false) => setOpen((o) => ({ ...o, [k]: !(o[k] ?? def) }));
  const empty = data && !data.maven.length && !data.gradle?.length && !data.cargo.length && !data.go.length && !data.cmake?.length && !data.dotnet?.length;

  return (
    <div className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden font-sans">
      <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar shrink-0">
        <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted">Build Tools</span>
        <button onClick={load} className="p-1 text-jb-textDim hover:text-white rounded" title="Reload"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>
      <div className="flex-1 overflow-y-auto pb-3">
        {!data && !loading && <div className="p-4 text-jb-textDim text-[12px]">Could not read the project.</div>}
        {empty && <div className="p-4 text-jb-textDim text-[12px]">No pom.xml, build.gradle, Cargo.toml, go.mod, CMakeLists.txt or .csproj/.sln found.</div>}

        {data?.maven.map((p) => {
          const k = `mvn:${p.dir}`;
          return (
            <div key={k}>
              <Title>Maven</Title>
              <Row depth={0} label={`${p.artifactId || p.rel}`} hint={`${p.packaging} · ${p.rel}`} open={isOpen(k, true)} onToggle={() => toggle(k, true)} />
              {isOpen(k, true) && (
                <>
                  <Row depth={1} label="Lifecycle" open={isOpen(k + ':l', true)} onToggle={() => toggle(k + ':l', true)} />
                  {isOpen(k + ':l', true) && data.phases.map((ph) => <Row key={ph} depth={2} label={ph} onRun={() => run(`mvn ${ph} (${p.artifactId})`, p.command, [ph], p.dir)} />)}
                  {p.plugins.length > 0 && <Row depth={1} label={`Plugins (${p.plugins.length})`} open={isOpen(k + ':p')} onToggle={() => toggle(k + ':p')} />}
                  {isOpen(k + ':p') && p.plugins.map((pl) => <Row key={pl.artifactId} depth={2} label={pl.artifactId} hint={`${pl.prefix}:help`} onRun={() => run(`mvn ${pl.prefix}:help`, p.command, [`${pl.prefix}:help`], p.dir)} />)}
                  {p.deps.length > 0 && <Row depth={1} label={`Dependencies (${p.deps.length})`} open={isOpen(k + ':d')} onToggle={() => toggle(k + ':d')} />}
                  {isOpen(k + ':d') && p.deps.map((d, i) => <Row key={i} depth={2} label={`${d.group}:${d.artifact}`} hint={`${d.version} ${d.scope !== 'compile' ? d.scope : ''}`} />)}
                </>
              )}
            </div>
          );
        })}

        {data?.gradle?.map((p) => {
          const k = `gradle:${p.dir}`;
          return (
            <div key={k}>
              <Title>Gradle</Title>
              <Row depth={0} label={p.name} hint={p.rel} open={isOpen(k, true)} onToggle={() => toggle(k, true)} />
              {isOpen(k, true) && (
                <>
                  <Row depth={1} label="Tasks" open={isOpen(k + ':t', true)} onToggle={() => toggle(k + ':t', true)} />
                  {isOpen(k + ':t', true) && p.tasks.map((t) => <Row key={t} depth={2} label={t} onRun={() => run(`gradle ${t} (${p.name})`, p.command, [t], p.dir)} />)}
                  {p.plugins.length > 0 && <Row depth={1} label={`Plugins (${p.plugins.length})`} open={isOpen(k + ':p')} onToggle={() => toggle(k + ':p')} />}
                  {isOpen(k + ':p') && p.plugins.map((pl) => <Row key={pl} depth={2} label={pl} />)}
                  {p.modules.length > 0 && <Row depth={1} label={`Modules (${p.modules.length})`} open={isOpen(k + ':m')} onToggle={() => toggle(k + ':m')} />}
                  {isOpen(k + ':m') && p.modules.map((m) => <Row key={m} depth={2} label={m} />)}
                  {p.deps.length > 0 && <Row depth={1} label={`Dependencies (${p.deps.length})`} open={isOpen(k + ':d')} onToggle={() => toggle(k + ':d')} />}
                  {isOpen(k + ':d') && p.deps.map((d, i) => <Row key={i} depth={2} label={`${d.group}:${d.artifact}`} hint={`${d.version} ${d.scope}`} />)}
                </>
              )}
            </div>
          );
        })}

        <EndpointsSection key={workspacePath} />

        {data?.cargo.map((root) => (
          <div key={root.dir}>
            <Title>Cargo</Title>
            {root.error && <div className="px-3 py-1 text-[11.5px] text-jb-red">{root.error}</div>}
            {root.packages?.map((pkg) => {
              const k = `cargo:${pkg.manifest}`; const cwd = dirOf(pkg.manifest);
              return (
                <div key={k}>
                  <Row depth={0} label={pkg.name} hint={pkg.version} open={isOpen(k, true)} onToggle={() => toggle(k, true)} />
                  {isOpen(k, true) && (
                    <>
                      {[['build', ['build']], ['test', ['test']], ['check', ['check']]].map(([n, a]) => <Row key={n as string} depth={1} label={`cargo ${n}`} onRun={() => run(`cargo ${n} (${pkg.name})`, 'cargo', a as string[], cwd)} />)}
                      {pkg.targets.map((t) => {
                        const args = t.kind === 'bin' ? ['run', '--bin', t.name] : t.kind === 'example' ? ['run', '--example', t.name] : t.kind === 'test' ? ['test', '--test', t.name] : t.kind === 'bench' ? ['bench', '--bench', t.name] : null;
                        return <Row key={t.kind + t.name} depth={1} label={t.name} hint={t.kind} onRun={args ? () => run(`cargo ${args.join(' ')}`, 'cargo', args, cwd) : undefined} />;
                      })}
                      {pkg.deps.length > 0 && <Row depth={1} label={`Dependencies (${pkg.deps.length})`} open={isOpen(k + ':d')} onToggle={() => toggle(k + ':d')} />}
                      {isOpen(k + ':d') && pkg.deps.map((d, i) => <Row key={i} depth={2} label={d.name} hint={`${d.req}${d.kind !== 'normal' ? ' · ' + d.kind : ''}`} />)}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ))}

        {data?.go.map((m) => {
          const k = `go:${m.dir}`;
          return (
            <div key={k}>
              <Title>Go</Title>
              {m.error && <div className="px-3 py-1 text-[11.5px] text-jb-red">{m.error}</div>}
              <Row depth={0} label={m.module} hint={m.goVersion && `go ${m.goVersion}`} open={isOpen(k, true)} onToggle={() => toggle(k, true)} />
              {isOpen(k, true) && (
                <>
                  {[['build', ['build', './...']], ['test', ['test', './...']], ['vet', ['vet', './...']], ['mod tidy', ['mod', 'tidy']]].map(([n, a]) => <Row key={n as string} depth={1} label={`go ${n}`} onRun={() => run(`go ${n} (${m.module})`, 'go', a as string[], m.dir)} />)}
                  {m.packages.filter((p) => p.name === 'main').map((p) => <Row key={p.importPath} depth={1} label={`run ${p.rel}`} hint="main" onRun={() => run(`go run ${p.rel}`, 'go', ['run', p.rel === '.' ? '.' : `./${p.rel}`], m.dir)} />)}
                  {m.requires.length > 0 && <Row depth={1} label={`Dependencies (${m.requires.length})`} open={isOpen(k + ':d')} onToggle={() => toggle(k + ':d')} />}
                  {isOpen(k + ':d') && m.requires.map((r) => <Row key={r.path} depth={2} label={r.path} hint={r.version + (r.indirect ? ' · indirect' : '')} />)}
                </>
              )}
            </div>
          );
        })}
        {data?.cmake && data.cmake.length > 0 && (
          <div>
            <Title>CMake & C/C++</Title>
            {data.cmake.map((p) => {
              const k = `cmake:${p.dir}:${p.file}`;
              return (
                <div key={k}>
                  <Row depth={0} label={p.name} hint={`${p.type.toUpperCase()} · ${p.file}`} open={isOpen(k, true)} onToggle={() => toggle(k, true)} />
                  {isOpen(k, true) && (
                    <>
                      {p.type === 'cmake' ? (
                        <>
                          <Row depth={1} label="cmake Configure (-B build)" onRun={() => run(`cmake configure (${p.name})`, 'cmake', ['-B', 'build'], p.dir)} />
                          <Row depth={1} label="cmake Build (--build build)" onRun={() => run(`cmake build (${p.name})`, 'cmake', ['--build', 'build'], p.dir)} />
                          <Row depth={1} label="cmake Clean (--target clean)" onRun={() => run(`cmake clean (${p.name})`, 'cmake', ['--build', 'build', '--target', 'clean'], p.dir)} />
                          {p.targets.filter((t) => t !== 'all').map((t) => (
                            <Row key={t} depth={1} label={`Target: ${t}`} hint="build" onRun={() => run(`cmake build ${t}`, 'cmake', ['--build', 'build', '--target', t], p.dir)} />
                          ))}
                        </>
                      ) : (
                        <>
                          <Row depth={1} label="make all" onRun={() => run(`make all (${p.name})`, 'make', ['all'], p.dir)} />
                          <Row depth={1} label="make clean" onRun={() => run(`make clean (${p.name})`, 'make', ['clean'], p.dir)} />
                          {p.targets.map((t) => (
                            <Row key={t} depth={1} label={`make ${t}`} onRun={() => run(`make ${t}`, 'make', [t], p.dir)} />
                          ))}
                        </>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {data?.dotnet && data.dotnet.length > 0 && (
          <div>
            <Title>.NET Projects</Title>
            {data.dotnet.map((p) => {
              const k = `dotnet:${p.dir}:${p.file}`;
              return (
                <div key={k}>
                  <Row depth={0} label={p.name} hint={p.targetFramework || p.file} open={isOpen(k, true)} onToggle={() => toggle(k, true)} />
                  {isOpen(k, true) && (
                    <>
                      <Row depth={1} label="dotnet build" onRun={() => run(`dotnet build (${p.name})`, 'dotnet', ['build'], p.dir)} />
                      {p.isExecutable && <Row depth={1} label="dotnet run" onRun={() => run(`dotnet run (${p.name})`, 'dotnet', ['run'], p.dir)} />}
                      <Row depth={1} label="dotnet test" onRun={() => run(`dotnet test (${p.name})`, 'dotnet', ['test'], p.dir)} />
                      <Row depth={1} label="dotnet restore" onRun={() => run(`dotnet restore (${p.name})`, 'dotnet', ['restore'], p.dir)} />
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {data?.toolchains && data.toolchains.length > 0 && (
          <div>
            <Title>Toolchains & Linkers</Title>
            <Row depth={0} label={`Detected Utilities (${data.toolchains.length})`} open={isOpen('toolchains', true)} onToggle={() => toggle('toolchains', true)} />
            {isOpen('toolchains', true) && (
              <>
                {data.toolchains.map((t) => (
                  <div key={t.id} className="flex items-center justify-between py-1 px-3 text-[11.5px] hover:bg-jb-hover pl-6">
                    <div className="flex items-center gap-1.5 truncate">
                      <div className="w-1.5 h-1.5 rounded-full bg-jb-green shrink-0" />
                      <span className="font-medium text-jb-text truncate">{t.name}</span>
                    </div>
                    <span className="text-[10px] text-jb-textDim shrink-0 ml-2" title={t.path}>
                      {t.version ? t.version.slice(0, 32) : t.binary}
                    </span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};