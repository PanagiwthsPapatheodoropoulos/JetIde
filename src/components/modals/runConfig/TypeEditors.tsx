import React, { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { RunConfig } from '../../../types/ide';
import { INPUT, IS_WIN, SHELLS } from './migrateLegacy';
import { ArgsInput, Check, EditorProps, PathInput, Row, WorkDir } from './sharedFields';

// ----------------------------------------------------------------------------- type editors
export const MavenEditor: React.FC<EditorProps> = (p) => {
  const { cfg, set, pickFile } = p;
  return (
    <div className="space-y-2.5">
      <Row label="Goals:"><input className={INPUT} value={cfg.goals ?? ''} onChange={(e) => set({ goals: e.target.value })} placeholder="clean install   |   spring-boot:run   |   compile flyway:migrate" /></Row>
      <Row label="Profiles (-P):"><input className={INPUT} value={cfg.profiles ?? ''} onChange={(e) => set({ profiles: e.target.value })} placeholder="dev,local" /></Row>
      <Row label="Settings (-s):"><PathInput value={cfg.settingsFile ?? ''} onChange={(v) => set({ settingsFile: v })} placeholder="custom settings.xml (optional)" onBrowse={async () => { const f = await pickFile(); if (f) set({ settingsFile: f }); }} /></Row>
      <Row label="Threads (-T):"><input className={`${INPUT} !w-32`} value={cfg.threads ?? ''} onChange={(e) => set({ threads: e.target.value.replace(/[^\w.]/g, '') })} placeholder="4  or  1C" /></Row>
      <Row label="Flags:">
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Check label="Offline (-o)" checked={!!cfg.offline} onChange={(v) => set({ offline: v })} />
          <Check label="Skip tests (-DskipTests)" checked={!!cfg.skipTests} onChange={(v) => set({ skipTests: v })} />
          <Check label="Update snapshots (-U)" checked={!!cfg.updateSnapshots} onChange={(v) => set({ updateSnapshots: v })} />
        </div>
      </Row>
      <Row label="MAVEN_OPTS:"><input className={INPUT} value={cfg.mavenOpts ?? ''} onChange={(e) => set({ mavenOpts: e.target.value })} placeholder="-Xmx2048m" /></Row>
      <Row label="Extra args:"><input className={INPUT} value={cfg.programArgs ?? ''} onChange={(e) => set({ programArgs: e.target.value })} placeholder="-Dspring.profiles.active=dev" /></Row>
      <WorkDir {...p} />
    </div>
  );
};

export const GradleEditor: React.FC<EditorProps> = (p) => {
  const { cfg, set } = p;
  return (
    <div className="space-y-2.5">
      <Row label="Tasks:">
        <input
          className={INPUT}
          value={cfg.gradleTasks ?? ''}
          onChange={(e) => set({ gradleTasks: e.target.value })}
          placeholder="bootRun   |   build   |   classes   |   clean test"
        />
      </Row>
      <Row label="Flags:">
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Check label="Offline (--offline)" checked={!!cfg.gradleOffline} onChange={(v) => set({ gradleOffline: v })} />
          <Check label="Continuous (-t)" checked={!!cfg.gradleContinuous} onChange={(v) => set({ gradleContinuous: v })} />
          <Check label="Stacktrace (--stacktrace)" checked={!!cfg.gradleStacktrace} onChange={(v) => set({ gradleStacktrace: v })} />
        </div>
      </Row>
      <Row label="JVM options:">
        <input
          className={INPUT}
          value={cfg.gradleVmOptions ?? ''}
          onChange={(e) => set({ gradleVmOptions: e.target.value })}
          placeholder="-Xmx2048m -XX:MaxMetaspaceSize=512m"
        />
      </Row>
      <Row label="Arguments:">
        <input
          className={INPUT}
          value={cfg.programArgs ?? ''}
          onChange={(e) => set({ programArgs: e.target.value })}
          placeholder="-Penv=dev --info"
        />
      </Row>
      <WorkDir {...p} />
    </div>
  );
};

export const NpmEditor: React.FC<EditorProps & { ws: string }> = (p) => {
  const { cfg, set, ws } = p;
  const pm = cfg.packageManager || 'npm';
  const [knownScripts, setKnownScripts] = useState<string[]>([]);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const targetDir = cfg.cwd || ws;
        const res = await fetch(`/api/fs/read?path=${encodeURIComponent(`${targetDir}/package.json`)}`);
        const data = await res.json();
        if (alive && data.success && data.content) {
          const pkg = JSON.parse(data.content);
          if (pkg.scripts && typeof pkg.scripts === 'object') {
            setKnownScripts(Object.keys(pkg.scripts));
          }
        }
      } catch {}
    })();
    return () => { alive = false; };
  }, [cfg.cwd, ws]);

  return (
    <div className="space-y-2.5">
      <Row label="Package manager:">
        <select
          value={pm}
          onChange={(e) => set({ packageManager: e.target.value as any, command: e.target.value })}
          className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px]"
        >
          {['npm', 'pnpm', 'yarn', 'bun'].map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </Row>
      <Row label="Script:">
        <div className="flex gap-2">
          {knownScripts.length > 0 ? (
            <select
              value={cfg.npmScript ?? ''}
              onChange={(e) => set({ npmScript: e.target.value })}
              className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px] min-w-[130px]"
            >
              <option value="">(Pick script…)</option>
              {knownScripts.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          ) : null}
          <input
            className={INPUT}
            value={cfg.npmScript ?? ''}
            onChange={(e) => set({ npmScript: e.target.value })}
            placeholder="dev   |   build   |   start   |   test"
          />
        </div>
      </Row>
      <Row label="Node options:">
        <input
          className={INPUT}
          value={cfg.nodeOptions ?? ''}
          onChange={(e) => set({ nodeOptions: e.target.value })}
          placeholder="--inspect --max-old-space-size=4096"
        />
      </Row>
      <Row label="Arguments:">
        <input
          className={INPUT}
          value={cfg.programArgs ?? ''}
          onChange={(e) => set({ programArgs: e.target.value })}
          placeholder="--port 3000 --host"
        />
      </Row>
      <WorkDir {...p} />
    </div>
  );
};

export const DockerEditor: React.FC<EditorProps> = (p) => {
  const { cfg, set, pickFile } = p;
  const isCompose = cfg.dockerMode !== 'image';
  return (
    <div className="space-y-2.5">
      <Row label="Mode:">
        <div className="flex gap-5">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="radio" className="accent-jb-blue" checked={isCompose} onChange={() => set({ dockerMode: 'compose' })} />
            Docker Compose
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="radio" className="accent-jb-blue" checked={!isCompose} onChange={() => set({ dockerMode: 'image' })} />
            Docker Run / Image
          </label>
        </div>
      </Row>
      {isCompose ? (
        <>
          <Row label="Compose file:">
            <PathInput
              value={cfg.composeFile ?? ''}
              onChange={(v) => set({ composeFile: v })}
              placeholder="docker-compose.yml"
              onBrowse={async () => { const f = await pickFile(); if (f) set({ composeFile: f }); }}
            />
          </Row>
          <Row label="Services:">
            <input
              className={INPUT}
              value={cfg.composeServices ?? ''}
              onChange={(e) => set({ composeServices: e.target.value })}
              placeholder="web db   (empty = all services in compose file)"
            />
          </Row>
        </>
      ) : (
        <Row label="Image:">
          <input
            className={INPUT}
            value={cfg.dockerImage ?? ''}
            onChange={(e) => set({ dockerImage: e.target.value })}
            placeholder="e.g. postgres:16-alpine   |   node:20"
          />
        </Row>
      )}
      <Row label="Options:">
        <input
          className={INPUT}
          value={cfg.dockerOptions ?? ''}
          onChange={(e) => set({ dockerOptions: e.target.value })}
          placeholder={isCompose ? '--build -d --remove-orphans' : '-p 8080:8080 -d --rm'}
        />
      </Row>
      <Row label="Arguments:">
        <input
          className={INPUT}
          value={cfg.programArgs ?? ''}
          onChange={(e) => set({ programArgs: e.target.value })}
          placeholder="passed to container"
        />
      </Row>
      <WorkDir {...p} />
    </div>
  );
};

export const ShellEditor: React.FC<EditorProps> = (p) => {
  const { cfg, set, pickFile } = p;
  const mode = cfg.shellMode === 'file' ? 'file' : 'inline';
  const interp = cfg.interpreter ?? (IS_WIN ? 'powershell.exe' : 'bash');
  const custom = !SHELLS.includes(interp);
  return (
    <div className="space-y-2.5">
      <Row label="Execute:">
        <div className="flex gap-5">
          <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" className="accent-jb-blue" checked={mode === 'file'} onChange={() => set({ shellMode: 'file' })} />Script file</label>
          <label className="flex items-center gap-1.5 cursor-pointer"><input type="radio" className="accent-jb-blue" checked={mode === 'inline'} onChange={() => set({ shellMode: 'inline' })} />Inline script</label>
        </div>
      </Row>
      {mode === 'file' ? (
        <Row label="Script file:"><PathInput value={cfg.scriptFile ?? ''} onChange={(v) => set({ scriptFile: v })} placeholder=".sh / .ps1 / .bat / .cmd" onBrowse={async () => { const f = await pickFile(); if (f) set({ scriptFile: f }); }} /></Row>
      ) : (
        <Row label="Script text:" top>
          <textarea
            rows={9} spellCheck={false} value={cfg.scriptText ?? ''} onChange={(e) => set({ scriptText: e.target.value })}
            placeholder={IS_WIN ? 'Write-Host "Hello"' : 'echo "Hello"'}
            className={`${INPUT} resize-y leading-5`}
          />
        </Row>
      )}
      <Row label="Interpreter:">
        <div className="flex gap-1.5">
          <select
            value={custom ? '__custom' : interp}
            onChange={(e) => set({ interpreter: e.target.value === '__custom' ? '' : e.target.value })}
            className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none focus:border-jb-blue text-[12px]"
          >
            {SHELLS.map((s) => <option key={s} value={s}>{s}</option>)}
            <option value="__custom">Custom…</option>
          </select>
          {custom && <input className={INPUT} value={interp} onChange={(e) => set({ interpreter: e.target.value })} placeholder="C:\path\to\interpreter.exe" />}
        </div>
      </Row>
      <Row label="Interp. options:"><input className={INPUT} value={cfg.interpreterOptions ?? ''} onChange={(e) => set({ interpreterOptions: e.target.value })} placeholder="-NoProfile -ExecutionPolicy Bypass   |   -e" /></Row>
      <Row label="Script args:"><input className={INPUT} value={cfg.programArgs ?? ''} onChange={(e) => set({ programArgs: e.target.value })} /></Row>
      <WorkDir {...p} />
    </div>
  );
};

const classFromPath = (p: string): string => {
  const n = p.replace(/\\/g, '/');
  for (const m of ['/src/main/java/', '/src/test/java/', '/src/java/', '/src/']) {
    const i = n.indexOf(m);
    if (i >= 0) return n.slice(i + m.length).replace(/\.java$/, '').replace(/\//g, '.');
  }
  return (n.split('/').pop() || '').replace(/\.java$/, '');
};

export const JavaEditor: React.FC<EditorProps & { ws: string }> = (p) => {
  const { cfg, set, pickDir, pickFile, ws } = p;
  const [mains, setMains] = useState<string[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const jar = cfg.javaMode === 'jar';

  const scan = async () => {
    setScanning(true);
    try {
      const r = await fetch('/api/fs/grep', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspacePath: ws, query: String.raw`static\s+void\s+main\s*\(`, isRegex: true, fileMask: '*.java', limit: 80 }),
      });
      const d = await r.json();
      setMains([...new Set<string>((d.matches || []).map((m: any) => classFromPath(m.filePath)))].sort());
    } catch { setMains([]); }
    setScanning(false);
  };

  return (
    <div className="space-y-2.5">
      <Row label="Run:">
        <select value={jar ? 'jar' : 'class'} onChange={(e) => set({ javaMode: e.target.value as 'class' | 'jar' })} className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px]">
          <option value="class">Main class</option>
          <option value="jar">JAR file</option>
        </select>
      </Row>
      {jar ? (
        <Row label="JAR file:"><PathInput value={cfg.jarPath ?? ''} onChange={(v) => set({ jarPath: v })} onBrowse={async () => { const f = await pickFile(); if (f) set({ jarPath: f }); }} /></Row>
      ) : (
        <>
          <Row label="Main class:">
            <div className="flex gap-1.5">
              <input className={INPUT} value={cfg.mainClass ?? ''} onChange={(e) => set({ mainClass: e.target.value })} placeholder="com.example.Application" />
              <button type="button" onClick={scan} className="px-2.5 py-1 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-[11.5px] shrink-0">{scanning ? 'Scanning…' : 'Scan'}</button>
            </div>
          </Row>
          {mains && (
            <Row label="">
              <div className="border border-jb-border rounded max-h-32 overflow-y-auto bg-jb-bg">
                {mains.length === 0 && <div className="px-3 py-1.5 text-jb-textDim italic">No class with a main method found</div>}
                {mains.map((m) => (
                  <div key={m} onClick={() => { set({ mainClass: m }); setMains(null); }} className="px-3 py-1 cursor-pointer hover:bg-jb-hover font-mono text-[12px] truncate">{m}</div>
                ))}
              </div>
            </Row>
          )}
        </>
      )}
      <Row label="VM options:"><input className={INPUT} value={cfg.vmOptions ?? ''} onChange={(e) => set({ vmOptions: e.target.value })} placeholder="-Xms256m -Xmx1g -Dspring.profiles.active=dev" /></Row>
      <Row label="Program args:"><input className={INPUT} value={cfg.programArgs ?? ''} onChange={(e) => set({ programArgs: e.target.value })} placeholder="passed to main(String[] args)" /></Row>
      <Row label="JRE / JDK home:"><PathInput value={cfg.jrePath ?? ''} onChange={(v) => set({ jrePath: v })} placeholder="(default: Settings / JAVA_HOME)" onBrowse={async () => { const d = await pickDir(cfg.jrePath || undefined); if (d) set({ jrePath: d }); }} /></Row>
      <Row label="Classpath:"><input className={INPUT} value={cfg.classpath ?? ''} onChange={(e) => set({ classpath: e.target.value })} placeholder="target/classes;libs/*   (optional)" /></Row>
      <WorkDir {...p} />
    </div>
  );
};

export const PythonEditor: React.FC<EditorProps> = (p) => {
  const { cfg, set, pickFile } = p;
  const module = cfg.pythonMode === 'module';
  return (
    <div className="space-y-2.5">
      <Row label="Run:">
        <select value={module ? 'module' : 'script'} onChange={(e) => set({ pythonMode: e.target.value as 'script' | 'module' })} className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px]">
          <option value="script">Script file</option>
          <option value="module">Module name (-m)</option>
        </select>
      </Row>
      {module
        ? <Row label="Module:"><input className={INPUT} value={cfg.module ?? ''} onChange={(e) => set({ module: e.target.value })} placeholder="uvicorn   |   package.submodule" /></Row>
        : <Row label="Script:"><PathInput value={cfg.file ?? ''} onChange={(v) => set({ file: v })} onBrowse={async () => { const f = await pickFile(); if (f) set({ file: f }); }} /></Row>}
      <Row label="Interpreter:"><PathInput value={cfg.pythonPath ?? ''} onChange={(v) => set({ pythonPath: v })} placeholder="(empty = workspace interpreter / .venv)" onBrowse={async () => { const f = await pickFile(); if (f) set({ pythonPath: f }); }} /></Row>
      <Row label="Parameters:"><input className={INPUT} value={cfg.programArgs ?? ''} onChange={(e) => set({ programArgs: e.target.value })} placeholder={module ? 'main:app --reload' : '--flag value'} /></Row>
      <WorkDir {...p} />
    </div>
  );
};

export const GenericEditor: React.FC<EditorProps & { argsKey: number; update: (f: Partial<RunConfig>) => void }> = (p) => {
  const { cfg, set, argsKey } = p;
  return (
    <div className="space-y-2.5">
      <Row label="Command:"><input className={INPUT} value={cfg.command} onChange={(e) => set({ command: e.target.value })} /></Row>
      <Row label="Arguments:"><ArgsInput key={argsKey} value={cfg.args} onChange={(a) => set({ args: a })} /></Row>
      <WorkDir {...p} />
    </div>
  );
};

export const CompoundEditor: React.FC<{ cfg: RunConfig; set: (f: Partial<RunConfig>) => void; others: RunConfig[] }> = ({ cfg, set, others }) => {
  const members = cfg.compound ?? [];
  const sequential = cfg.compoundMode === 'sequential';
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= members.length) return;
    const n = [...members];
    [n[i], n[j]] = [n[j], n[i]];
    set({ compound: n });
  };
  return (
    <div className="space-y-2.5">
      <Row label="Run:">
        <select value={sequential ? 'sequential' : 'parallel'} onChange={(e) => set({ compoundMode: e.target.value as 'parallel' | 'sequential' })} className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px]">
          <option value="parallel">All in parallel</option>
          <option value="sequential">One after another (each must exit with code 0)</option>
        </select>
      </Row>
      <div className="border border-jb-border rounded divide-y divide-jb-border/50 max-h-52 overflow-y-auto">
        {others.filter((c) => !c.compound).map((c) => {
          const on = members.includes(c.name);
          return (
            <label key={c.name} className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-jb-hover">
              <input type="checkbox" className="accent-jb-blue" checked={on} onChange={() => set({ compound: on ? members.filter((n) => n !== c.name) : [...members, c.name] })} />
              <span className="truncate flex-1">{c.name}</span>
            </label>
          );
        })}
        {others.filter((c) => !c.compound).length === 0 && <div className="p-3 text-jb-textDim">Add other configurations first (+).</div>}
      </div>
      {sequential && members.length > 1 && (
        <div className="space-y-1">
          <div className="text-[11px] text-jb-textDim">Run order</div>
          {members.map((n, i) => (
            <div key={n} className="flex items-center gap-2 px-2 py-0.5 rounded bg-jb-bg/60 border border-jb-border/60">
              <span className="text-jb-textDim w-4">{i + 1}.</span><span className="truncate flex-1">{n}</span>
              <button type="button" onClick={() => move(i, -1)} className="p-0.5 hover:text-white text-jb-textDim"><ArrowUp className="w-3 h-3" /></button>
              <button type="button" onClick={() => move(i, 1)} className="p-0.5 hover:text-white text-jb-textDim"><ArrowDown className="w-3 h-3" /></button>
            </div>
          ))}
        </div>
      )}
      <p className="text-[11px] text-jb-textDim">Stop ends every member.</p>
    </div>
  );
};

// ----------------------------------------------------------------------------- Android / Flutter / React Native
const readText = async (p: string): Promise<string> => {
  try {
    const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(p)}`)).json();
    return d.success && typeof d.content === 'string' ? d.content : '';
  } catch { return ''; }
};

/** Names declared inside `productFlavors { ... }` (Groovy and Kotlin DSL). */
const parseFlavors = (g: string): string[] => {
  const at = g.search(/productFlavors\s*\{/);
  if (at < 0) return [];
  const open = g.indexOf('{', at);
  const names: string[] = [];
  let depth = 0;
  for (let i = open; i < g.length; i++) {
    const c = g[i];
    if (c === '{') {
      if (depth === 1) {
        const m = /(?:(?:create|register|maybeCreate)\s*\(\s*["'](\w+)["']\s*\)|["']?(\w+)["']?)\s*$/.exec(g.slice(Math.max(open, i - 80), i));
        const n = m?.[1] || m?.[2];
        if (n && n !== 'productFlavors') names.push(n);
      }
      depth++;
    } else if (c === '}' && --depth === 0) break;
  }
  return [...new Set(names)];
};
const variantsFrom = (flavors: string[]) => (flavors.length ? flavors.flatMap((f) => [`${f}Debug`, `${f}Release`]) : ['Debug', 'Release']);

export const AndroidEditor: React.FC<EditorProps & { ws: string }> = (p) => {
  const { cfg, set, ws } = p;
  const mode = cfg.androidMode ?? 'native';
  const base = cfg.cwd || ws;
  const [modules, setModules] = useState<string[]>([]);
  const [variants, setVariants] = useState<string[]>(['Debug', 'Release']);

  // Modules come from settings.gradle(.kts); variants from the selected module's productFlavors (debounced: typed per keystroke).
  React.useEffect(() => {
    if (mode !== 'native') return;
    let alive = true;
    const t = setTimeout(async () => {
      const settings = (await readText(`${base}/settings.gradle.kts`)) || (await readText(`${base}/settings.gradle`));
      const mods = [...new Set(settings.split(/\r?\n/).filter((l) => /^\s*include\b/.test(l)).flatMap((l) => [...l.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])))];
      const dir = (cfg.androidModule || mods[0] || 'app').replace(/^:/, '').replace(/:/g, '/').replace(/\.\./g, '');
      const gradle = (await readText(`${base}/${dir}/build.gradle.kts`)) || (await readText(`${base}/${dir}/build.gradle`));
      if (!alive) return;
      setModules(mods);
      setVariants(variantsFrom(parseFlavors(gradle)));
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [base, mode, cfg.androidModule]);

  return (
    <div className="space-y-2.5">
      <Row label="Platform:">
        <select value={mode} onChange={(e) => set({ androidMode: e.target.value as 'native' | 'flutter' | 'reactnative' })} className="bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px]">
          <option value="native">Android (Gradle)</option>
          <option value="flutter">Flutter</option>
          <option value="reactnative">React Native</option>
        </select>
      </Row>
      {mode === 'native' && (
        <Row label="Module:">
          <input className={INPUT} list="jetide-android-modules" value={cfg.androidModule ?? ''} placeholder="(default: first application module)"
            onChange={(e) => set({ androidModule: e.target.value.replace(/\.\./g, '').replace(/[^\w:/.\-]/g, '') })} />
          <datalist id="jetide-android-modules">{modules.map((m) => <option key={m} value={m} />)}</datalist>
        </Row>
      )}
      <Row label={mode === 'flutter' ? 'Flavor:' : 'Variant:'}>
        <input className={`${INPUT} !w-56`} list="jetide-android-variants" value={cfg.androidVariant ?? ''} placeholder={mode === 'native' ? 'Debug | Release | freeDebug' : '(optional)'}
          onChange={(e) => set({ androidVariant: e.target.value.replace(/[^\w]/g, '') })} />
        <datalist id="jetide-android-variants">{variants.map((v) => <option key={v} value={v} />)}</datalist>
      </Row>
      {mode === 'native' && (
        <>
          <Row label="Package:"><input className={INPUT} value={cfg.androidPackage ?? ''} placeholder="(auto: applicationId + debug suffix)" onChange={(e) => set({ androidPackage: e.target.value.replace(/[^\w.]/g, '') })} /></Row>
          <Row label="Launch activity:"><input className={INPUT} value={cfg.androidActivity ?? ''} placeholder="(auto: launcher activity)  e.g. com.example.MainActivity" onChange={(e) => set({ androidActivity: e.target.value.replace(/[^\w./]/g, '') })} /></Row>
        </>
      )}
      <Row label="Arguments:"><input className={INPUT} value={cfg.programArgs ?? ''} onChange={(e) => set({ programArgs: e.target.value })} placeholder={mode === 'flutter' ? '--dart-define=ENV=dev' : mode === 'reactnative' ? '--port 8081' : '-Pfoo=bar'} /></Row>
      <WorkDir {...p} />
      <p className="text-[11px] text-jb-textDim">Runs on the device selected in the toolbar.</p>
    </div>
  );
};
