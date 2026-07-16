import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { BeforeLaunchTask } from '../../../types/ide';
import { INPUT, IS_WIN, uid } from './migrateLegacy';

// ----------------------------------------------------------------------------- environment table
export function parseDotEnv(text: string): Array<{ k: string; v: string }> {
  const out: Array<{ k: string; v: string }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let v = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    out.push({ k: line.slice(0, eq).trim(), v });
  }
  return out;
}

export const EnvTable: React.FC<{ env: Record<string, string>; legacy?: string; onChange: (env: Record<string, string>) => void }> = ({ env, legacy, onChange }) => {
  const [rows, setRows] = useState<Array<{ k: string; v: string }>>(() => {
    const base: Record<string, string> = {};
    for (const pair of String(legacy || '').split(';')) { const i = pair.indexOf('='); if (i > 0) base[pair.slice(0, i).trim()] = pair.slice(i + 1).trim(); }
    return Object.entries({ ...base, ...env }).map(([k, v]) => ({ k, v }));
  });
  const commit = (next: Array<{ k: string; v: string }>) => {
    setRows(next);
    const o: Record<string, string> = {};
    for (const r of next) if (r.k.trim()) o[r.k.trim()] = r.v;
    onChange(o);
  };
  const mergeIn = (base: Array<{ k: string; v: string }>, add: Array<{ k: string; v: string }>) => {
    const out = base.filter((r) => r.k.trim() || r.v);
    for (const a of add) { const i = out.findIndex((r) => r.k === a.k); if (i >= 0) out[i] = a; else out.push(a); }
    return out;
  };
  return (
    <div className="space-y-1.5">
      {rows.length > 0 && (
        <div className="border border-jb-border rounded divide-y divide-jb-border/40">
          {rows.map((r, i) => (
            <div key={i} className="flex items-center">
              <input
                value={r.k} placeholder="NAME" spellCheck={false}
                onChange={(e) => commit(rows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))}
                onPaste={(e) => {
                  const t = e.clipboardData.getData('text');
                  if (!/\r?\n/.test(t) && !/^\s*(export\s+)?[A-Za-z_]\w*=/.test(t)) return;
                  const parsed = parseDotEnv(t);
                  if (!parsed.length) return;
                  e.preventDefault();
                  commit(mergeIn(rows.filter((_, j) => j !== i || r.k.trim() || r.v), parsed));
                }}
                className="w-2/5 bg-transparent px-2 py-1 text-white font-mono text-[12px] outline-none border-r border-jb-border/40"
              />
              <input
                value={r.v} placeholder="value  (${workspaceFolder}, ${env:PATH} are expanded)" spellCheck={false}
                onChange={(e) => commit(rows.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))}
                className="flex-1 bg-transparent px-2 py-1 text-white font-mono text-[12px] outline-none"
              />
              <button type="button" onClick={() => commit(rows.filter((_, j) => j !== i))} className="px-2 text-jb-textDim hover:text-jb-red"><X className="w-3 h-3" /></button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setRows([...rows, { k: '', v: '' }])} className="px-2 py-0.5 rounded border border-jb-border hover:bg-jb-hover text-[11.5px] flex items-center gap-1"><Plus className="w-3 h-3" />Add</button>
        <button
          type="button"
          onClick={() => navigator.clipboard.readText().then((t) => { const p = parseDotEnv(t); if (p.length) commit(mergeIn(rows, p)); }).catch(() => {})}
          className="px-2 py-0.5 rounded border border-jb-border hover:bg-jb-hover text-[11.5px]"
          title="Reads KEY=VALUE lines (.env format) from the clipboard"
        >Paste .env from clipboard</button>
        <span className="text-[11px] text-jb-textDim">or paste several lines into a NAME field</span>
      </div>
    </div>
  );
};

// ----------------------------------------------------------------------------- Before launch
const KIND_LABEL: Record<BeforeLaunchTask['kind'], string> = {
  config: 'Run Another Configuration',
  maven: 'Run Maven Goal',
  gradle: 'Run Gradle Task',
  npm: 'Run npm Script',
  shell: 'Run Shell Script',
  build: 'Build Project',
};

export const BeforeLaunchEditor: React.FC<{ tasks: BeforeLaunchTask[]; others: string[]; onChange: (t: BeforeLaunchTask[]) => void }> = ({ tasks, others, onChange }) => {
  const [menu, setMenu] = useState(false);
  const patch = (i: number, f: Partial<BeforeLaunchTask>) => onChange(tasks.map((t, j) => (j === i ? { ...t, ...f } : t)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= tasks.length) return;
    const n = [...tasks];
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  const add = (kind: BeforeLaunchTask['kind']) => {
    onChange([...tasks, {
      id: uid(), kind, enabled: true, stopOnError: true,
      ...(kind === 'config' ? { configName: others[0] ?? '' } : {}),
      ...(kind === 'maven' ? { goals: 'clean package' } : {}),
      ...(kind === 'gradle' ? { gradleTasks: 'classes' } : {}),
      ...(kind === 'npm' ? { npmScript: 'build' } : {}),
      ...(kind === 'shell' ? { interpreter: IS_WIN ? 'powershell.exe' : 'bash', script: '' } : {}),
    }]);
    setMenu(false);
  };
  return (
    <div className="space-y-2">
      {tasks.length === 0 && <div className="text-jb-textDim text-[11.5px]">No tasks. They run top to bottom before the configuration starts.</div>}
      {tasks.map((t, i) => (
        <div key={t.id} className="border border-jb-border rounded bg-jb-bg/50 p-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <input type="checkbox" className="accent-jb-blue" title="Enabled" checked={t.enabled !== false} onChange={(e) => patch(i, { enabled: e.target.checked })} />
            <span className="font-medium text-white">{i + 1}. {KIND_LABEL[t.kind]}</span>
            <label className="ml-auto flex items-center gap-1 text-[11px] text-jb-textMuted cursor-pointer" title="If this task exits with a non-zero code, the launch is aborted">
              <input type="checkbox" className="accent-jb-blue" checked={t.stopOnError !== false} onChange={(e) => patch(i, { stopOnError: e.target.checked })} />Stop on error
            </label>
            <button type="button" title="Move up" onClick={() => move(i, -1)} className="p-0.5 text-jb-textDim hover:text-white"><ArrowUp className="w-3.5 h-3.5" /></button>
            <button type="button" title="Move down" onClick={() => move(i, 1)} className="p-0.5 text-jb-textDim hover:text-white"><ArrowDown className="w-3.5 h-3.5" /></button>
            <button type="button" title="Remove" onClick={() => onChange(tasks.filter((_, j) => j !== i))} className="p-0.5 text-jb-textDim hover:text-jb-red"><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
          {t.kind === 'config' && (
            <select value={t.configName ?? ''} onChange={(e) => patch(i, { configName: e.target.value })} className="w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none text-[12px]">
              {t.configName && !others.includes(t.configName) && <option value={t.configName}>{t.configName} (missing)</option>}
              {others.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          )}
          {t.kind === 'maven' && (
            <div className="flex gap-1.5">
              <input className={INPUT} value={t.goals ?? ''} onChange={(e) => patch(i, { goals: e.target.value })} placeholder="goals: compile flyway:migrate" />
              <input className={`${INPUT} !w-40`} value={t.profiles ?? ''} onChange={(e) => patch(i, { profiles: e.target.value })} placeholder="profiles" />
            </div>
          )}
          {t.kind === 'gradle' && (
            <input className={INPUT} value={t.gradleTasks ?? ''} onChange={(e) => patch(i, { gradleTasks: e.target.value })} placeholder="tasks: classes   |   test" />
          )}
          {t.kind === 'npm' && (
            <input className={INPUT} value={t.npmScript ?? ''} onChange={(e) => patch(i, { npmScript: e.target.value })} placeholder="npm script: build   |   test" />
          )}
          {t.kind === 'shell' && (
            <div className="space-y-1.5">
              <textarea rows={3} spellCheck={false} className={`${INPUT} resize-y`} value={t.script ?? ''} onChange={(e) => patch(i, { script: e.target.value })} placeholder="inline script…" />
              <div className="flex gap-1.5">
                <input className={INPUT} value={t.scriptFile ?? ''} onChange={(e) => patch(i, { scriptFile: e.target.value })} placeholder="or a script file (wins over the inline text)" />
                <input className={`${INPUT} !w-36`} value={t.interpreter ?? ''} onChange={(e) => patch(i, { interpreter: e.target.value })} placeholder="interpreter" />
              </div>
            </div>
          )}
          {t.kind === 'build' && <div className="text-[11px] text-jb-textDim">Compiles the project: Maven compile, Gradle classes, npm run build, cargo build or go build (detected from the working directory).</div>}
        </div>
      ))}
      <div className="relative inline-block">
        <button type="button" onClick={() => setMenu((v) => !v)} className="px-2 py-0.5 rounded border border-jb-border hover:bg-jb-hover text-[11.5px] flex items-center gap-1"><Plus className="w-3 h-3" />Add task</button>
        {menu && (
          <div className="absolute left-0 top-7 w-56 bg-jb-panel border border-jb-border rounded-md shadow-2xl py-1 z-50 text-[12px]">
            {(Object.keys(KIND_LABEL) as Array<BeforeLaunchTask['kind']>).map((k) => (
              <button key={k} type="button" onClick={() => add(k)} className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white">{KIND_LABEL[k]}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
