import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { useIDE } from '../../context/IDEContext';
import { GitCommit as CommitIcon, GitBranch, Search, RefreshCw, ChevronDown, ChevronRight, ChevronLeft, Plus, Tag, Star, GitCompare } from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { DiffViewerModal } from '../editor/DiffViewerModal';
import { joinPath } from '../../utils/paths';
import { promptDialog } from '../../utils/dialogs';
import { GitCommit } from '../../types/ide';
import { useVirtualList } from '../../hooks/useVirtualList';
import { notificationStore, useNotificationState } from '../../store/notificationStore';
import { PAGE, RANGES, ROW_H, buildGraph, fmtDate } from './gitLog/gitGraph';
import { Dropdown, GraphCell, Opt } from './gitLog/GraphCell';
import { GitCommitContextMenu } from './gitLog/GitCommitContextMenu';

export const GitLogView: React.FC = () => {
  const { gitCommits, refreshGit, gitStatus, gitBranches, initGitRepo, workspacePath, openFile, runGit, createBranch, checkoutBranch, checkoutRemoteBranch } = useIDE();
  const { history: notifications } = useNotificationState();
  const clearNotifications = notificationStore.clearHistory;
  const repo = gitStatus?.repoPath || workspacePath;

  const [tab, setTab] = useState<'log' | 'console'>('log');
  const [q, setQ] = useState('');
  const [regex, setRegex] = useState(false);
  const [cs, setCs] = useState(false);
  const [branch, setBranch] = useState('');
  const [author, setAuthor] = useState('');
  const [range, setRange] = useState('');
  const [paths, setPaths] = useState('');
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [details, setDetails] = useState<{ files: Array<{ status: string; path: string }>; stat: string } | null>(null);
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [diffLocal, setDiffLocal] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number; hash: string } | null>(null);

  useEffect(() => {
    if (!ctx) return;
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest?.('[data-ctx-menu]')) setCtx(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtx(null); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [ctx]);

  const gitPost = (label: string, url: string, body: object, ok: string) =>
    runGit(label, () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: repo, ...body }) }), ok, { repoChanged: true });
  const [meta, setMeta] = useState<{ tags: string[]; authors: string[] }>({ tags: [], authors: [] });
  // content signature (not array identity): refreshGit() always creates a new array, which refetched the log + meta every time
  const headSig = useMemo(() => gitCommits.slice(0, 40).map((c) => `${c.hash}${(c.refs || []).join(',')}`).join('|'), [gitCommits]);
  const [showRefs, setShowRefs] = useState(true);
  const [open, setOpen] = useState({ local: true, remote: true, tags: false });

  useEffect(() => {
    const on = (e: Event) => setHistoryFile((e as CustomEvent).detail?.file ?? null);
    window.addEventListener('jetide:git-history', on);
    return () => window.removeEventListener('jetide:git-history', on);
  }, []);

  useEffect(() => {
    if (!repo || !gitStatus?.isGit) return;
    let alive = true;
    fetch(`/api/git/log-meta?path=${encodeURIComponent(repo)}`).then((r) => r.json()).then((d) => alive && setMeta({ tags: d.tags || [], authors: d.authors || [] })).catch(() => {});
    return () => { alive = false; };
  }, [repo, gitStatus?.isGit, headSig]);

  const baseQuery = useMemo(() => {
    const p = new URLSearchParams({ path: repo, limit: String(PAGE) });
    if (historyFile) p.set('file', historyFile);
    else paths.split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => p.append('paths', s));
    if (branch) p.set('branch', branch);
    if (author) p.set('author', author);
    const days = RANGES.find((r) => r[0] === range)?.[2] ?? 0;
    if (days) p.set('since', new Date(Date.now() - days * 86_400_000).toISOString());
    if (q.trim()) { p.set('grep', q.trim()); if (regex) p.set('regex', '1'); if (cs) p.set('case', '1'); }
    return p.toString();
  }, [repo, historyFile, paths, branch, author, range, q, regex, cs]);

  useEffect(() => {
    if (!repo || !gitStatus?.isGit) return;
    let alive = true;
    setLoading(true);
    const t = setTimeout(() => {
      fetch(`/api/git/log?${baseQuery}`).then((r) => r.json())
        .then((d) => { if (!alive) return; const list: GitCommit[] = d.commits || []; setCommits(list); setMore(list.length >= PAGE); })
        .catch(() => alive && setCommits([]))
        .finally(() => alive && setLoading(false));
    }, 200);
    return () => { alive = false; clearTimeout(t); };
  }, [baseQuery, repo, gitStatus?.isGit, headSig]);

  useEffect(() => {
    if (!sel || !repo) { setDetails(null); return; }
    let alive = true;
    fetch(`/api/git/commit-details?path=${encodeURIComponent(repo)}&hash=${encodeURIComponent(sel)}`)
      .then((r) => r.json()).then((d) => alive && setDetails({ files: d.files || [], stat: d.stat || '' })).catch(() => alive && setDetails(null));
    return () => { alive = false; };
  }, [sel, repo]);

  const filtered = !!(q.trim() || author || range || paths.trim() || historyFile);
  const graph = useMemo(() => (filtered ? null : buildGraph(commits)), [commits, filtered]);
  const laneCount = useMemo(() => {
    if (!graph || graph.length === 0) return 1;
    let max = 1;
    for (const r of graph) {
      if (r.lane + 1 > max) max = r.lane + 1;
      if (r.before.length > max) max = r.before.length;
      if (r.after.length > max) max = r.after.length;
      for (const pl of r.parentLanes) {
        if (pl + 1 > max) max = pl + 1;
      }
    }
    return Math.max(1, Math.min(25, max));
  }, [graph]);

  const remoteGroups = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const r of gitBranches?.remote ?? []) {
      const i = r.indexOf('/');
      const remote = i > 0 ? r.slice(0, i) : r;
      (m.get(remote) ?? m.set(remote, []).get(remote)!).push(r);
    }
    return m;
  }, [gitBranches]);

  const badges = useCallback((refs: string[] = []) => {
    const local = new Set<string>();
    const remote = new Map<string, string>();
    const tags: string[] = [];
    for (const r0 of refs) {
      let r = r0.startsWith('HEAD -> ') ? r0.slice(8) : r0;
      if (r === 'HEAD') continue;
      if (r.startsWith('tag: ')) { tags.push(r.slice(5)); continue; }
      const i = r.indexOf('/');
      if (i > 0 && remoteGroups.has(r.slice(0, i))) remote.set(r.slice(i + 1) + '\u0000' + r.slice(0, i), r);
      else local.add(r);
    }
    const out: Array<{ text: string; cls: string }> = [];
    for (const l of local) {
      const hit = [...remote.keys()].find((k) => k.startsWith(l + '\u0000'));
      if (hit) { out.push({ text: `${hit.split('\u0000')[1]} & ${l}`, cls: 'bg-jb-green/20 text-jb-green' }); remote.delete(hit); }
      else out.push({ text: l, cls: 'bg-jb-blue/20 text-jb-blue' });
    }
    for (const full of remote.values()) out.push({ text: full, cls: 'bg-jb-purple/20 text-jb-purple' });
    for (const t of tags) out.push({ text: t, cls: 'bg-jb-amber/20 text-jb-amber' });
    return out;
  }, [remoteGroups]);

  const vlist = useVirtualList(commits.length, ROW_H, 12);

  if (!gitStatus?.isGit) {
    return (
      <div className="h-full w-full bg-jb-bg flex flex-col items-center justify-center p-6 text-center select-none text-[13px] font-sans">
        <GitBranch className="w-10 h-10 text-jb-textDim opacity-40 mb-3" />
        <div className="font-medium text-white mb-1 text-[14px]">No Git Repository Configured</div>
        <div className="text-[12px] text-jb-textDim max-w-sm mb-4">This project directory is not yet tracked by Git.</div>
        <button onClick={initGitRepo} className="px-4 py-1.5 bg-jb-blue hover:bg-blue-600 text-white rounded text-[12.5px] font-medium flex items-center gap-2">
          <CommitIcon className="w-3.5 h-3.5" /><span>Initialize Git Repository</span>
        </button>
      </div>
    );
  }

  const loadMore = async () => {
    const d = await (await fetch(`/api/git/log?${baseQuery}&skip=${commits.length}`)).json().catch(() => ({}));
    const next: GitCommit[] = d.commits || [];
    setCommits((c) => [...c, ...next]);
    setMore(next.length >= PAGE);
  };

  const current = gitBranches?.current ?? null;
  // plain render functions (NOT components): defining components in here remounted every row on each render
  const refRow = (name: string, depth: number, icon: React.ReactNode, o: { label?: string; remote?: boolean } = {}) => (
    <div
      key={name}
      onClick={() => setBranch((b) => (b === name ? '' : name))}
      onDoubleClick={() => { if (name !== 'HEAD' && !meta.tags.includes(name)) (o.remote ? checkoutRemoteBranch(name) : checkoutBranch(name)); }}
      style={{ paddingLeft: 8 + depth * 14 }}
      className={`flex items-center gap-1.5 py-[3px] pr-2 cursor-pointer truncate ${branch === name ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}
      title={name}
    >
      {icon}<span className="truncate">{o.label ?? name}</span>
    </div>
  );
  const section = (id: 'local' | 'remote' | 'tags', title: string, children: () => React.ReactNode) => (
    <React.Fragment key={id}>
      <div onClick={() => setOpen((o) => ({ ...o, [id]: !o[id] }))} className="flex items-center gap-1 px-1.5 py-[3px] cursor-pointer hover:bg-jb-hover">
        {open[id] ? <ChevronDown className="w-3 h-3 text-jb-textDim" /> : <ChevronRight className="w-3 h-3 text-jb-textDim" />}<span>{title}</span>
      </div>
      {open[id] && children()}
    </React.Fragment>
  );

  const selected = commits.find((c) => c.hash === sel);
  const tbBtn = 'p-1.5 rounded hover:bg-jb-hover text-jb-textDim hover:text-white';

  return (
    <div className="flex flex-col h-full w-full bg-jb-bg text-[12.5px] select-none font-sans">
      <div className="h-7 flex items-center gap-4 px-3 border-b border-jb-border bg-jb-sidebar shrink-0">
        <span className="font-semibold text-white">Git</span>
        {(['log', 'console'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`h-full relative ${tab === t ? 'text-white' : 'text-jb-textMuted hover:text-white'}`}>
            {t === 'log' ? 'Log' : 'Console'}
            {tab === t && <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-jb-blue" />}
          </button>
        ))}
      </div>

      {tab === 'console' ? (
        <div className="flex-1 overflow-y-auto p-2 font-mono text-[12px] select-text">
          <button onClick={clearNotifications} className="mb-2 text-jb-textDim hover:text-white text-[11px]">Clear</button>
          {notifications.length === 0 && <div className="text-jb-textDim">No git output yet</div>}
          {[...notifications].reverse().map((n) => (
            <div key={n.id}><span className="text-jb-textDim">{new Date(n.time).toLocaleTimeString()} </span>{n.msg}</div>
          ))}
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">
          {/* left icon column + refs tree */}
          <div className="w-9 border-r border-jb-border bg-jb-sidebar flex flex-col items-center py-1 gap-0.5 shrink-0">
            <button className={tbBtn} title={showRefs ? 'Hide branches' : 'Show branches'} onClick={() => setShowRefs((s) => !s)}>{showRefs ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}</button>
            <button className={tbBtn} title="New branch…" onClick={async () => { const n = await promptDialog('New branch name:'); if (n?.trim()) await createBranch(n.trim()); }}><Plus className="w-3.5 h-3.5" /></button>
            <button className={tbBtn} title="Fetch all remotes" onClick={() => runGit('Fetching…', () => fetch(`/api/git/fetch?path=${encodeURIComponent(repo)}`), 'Fetched all remotes')}><RefreshCw className="w-3.5 h-3.5" /></button>
          </div>
          {showRefs && (
            <div className="w-56 border-r border-jb-border overflow-y-auto shrink-0 py-1">
              {refRow('HEAD', 0, <span className="w-3" />, { label: 'HEAD (Current Branch)' })}
              {section('local', 'Local', () => (gitBranches?.local ?? []).map((b) =>
                refRow(b, 1, b === current ? <Tag className="w-3 h-3 text-jb-amber" /> : <GitBranch className="w-3 h-3 text-jb-textDim" />)))}
              {section('remote', 'Remote', () => [...remoteGroups].map(([remote, list]) => (
                <React.Fragment key={remote}>
                  <div className="pl-5 py-[3px] text-jb-textMuted">{remote}</div>
                  {list.map((r) => refRow(r, 2, <Star className="w-3 h-3 text-jb-amber fill-jb-amber" />, { label: r.slice(remote.length + 1), remote: true }))}
                </React.Fragment>
              )))}
              {meta.tags.length > 0 && section('tags', 'Tags', () => meta.tags.map((t) => refRow(t, 1, <Tag className="w-3 h-3 text-jb-textDim" />)))}
            </div>
          )}

          {/* commits */}
          <div className="flex-1 min-w-0 flex flex-col">
            <div className="h-9 flex items-center gap-1 px-2 border-b border-jb-border shrink-0">
              <div className="flex items-center gap-1 bg-jb-bg border border-jb-border rounded px-1.5 h-6 w-64 focus-within:border-jb-blue">
                <Search className="w-3.5 h-3.5 text-jb-textDim shrink-0" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search commits" className="bg-transparent outline-none flex-1 min-w-0 text-white text-[12px]" />
                <button title="Regular expression" onClick={() => setRegex((v) => !v)} className={`px-1 rounded font-mono text-[11px] ${regex ? 'bg-jb-blue text-white' : 'text-jb-textDim hover:text-white'}`}>.*</button>
                <button title="Match case" onClick={() => setCs((v) => !v)} className={`px-1 rounded font-mono text-[11px] font-semibold ${cs ? 'bg-jb-blue text-white' : 'text-jb-textDim hover:text-white'}`}>Cc</button>
              </div>
              <Dropdown label={branch ? branch.replace(/^refs\/(heads|remotes)\//, '') : 'Branch'} active={!!branch}>
                {(close) => (
                  <>
                    <Opt on={() => { setBranch(''); close(); }} active={!branch}>All branches</Opt>
                    <Opt on={() => { setBranch('HEAD'); close(); }} active={branch === 'HEAD'}>HEAD</Opt>
                    {[...(gitBranches?.local ?? []), ...(gitBranches?.remote ?? [])].map((b) => <Opt key={b} on={() => { setBranch(b); close(); }} active={branch === b}>{b}</Opt>)}
                  </>
                )}
              </Dropdown>
              <Dropdown label={author || 'User'} active={!!author}>
                {(close) => (
                  <>
                    <Opt on={() => { setAuthor(''); close(); }} active={!author}>All users</Opt>
                    {meta.authors.map((a) => <Opt key={a} on={() => { setAuthor(a); close(); }} active={author === a}>{a}</Opt>)}
                  </>
                )}
              </Dropdown>
              <Dropdown label={RANGES.find((r) => r[0] === range)?.[1] && range ? RANGES.find((r) => r[0] === range)![1] : 'Date'} active={!!range}>
                {(close) => RANGES.map(([id, label]) => <Opt key={id} on={() => { setRange(id); close(); }} active={range === id}>{label}</Opt>)}
              </Dropdown>
              <Dropdown label={paths.trim() ? 'Paths ●' : 'Paths'} active={!!paths.trim()}>
                {() => (
                  <div className="p-2 w-72">
                    <div className="text-jb-textDim mb-1">Comma separated, relative to the repository</div>
                    <input value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="src/main, pom.xml" className="w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none focus:border-jb-blue" />
                  </div>
                )}
              </Dropdown>
              {historyFile && (
                <button onClick={() => setHistoryFile(null)} className="px-2 py-0.5 rounded bg-jb-blue/20 text-jb-blue text-[11px] truncate max-w-[200px]" title="Show all commits">
                  History: {historyFile.split(/[\\/]/).pop()} ✕
                </button>
              )}
              <button onClick={() => refreshGit()} className={`${tbBtn} ml-auto`} title="Refresh"><RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /></button>
            </div>

            <div ref={vlist.ref} className="flex-1 overflow-y-auto">
              {commits.length === 0 && <div className="p-4 text-center text-jb-textDim">{loading ? 'Loading…' : 'No commits found'}</div>}
              {vlist.padTop > 0 && <div style={{ height: vlist.padTop }} />}
              {commits.slice(vlist.start, vlist.end).map((c, k) => { const i = vlist.start + k; return (
                <div
                  key={c.hash}
                  onClick={() => setSel(c.hash)}
                  onContextMenu={(e) => { e.preventDefault(); setSel(c.hash); setCtx({ x: Math.min(e.clientX, window.innerWidth - 230), y: Math.min(e.clientY, window.innerHeight - 330), hash: c.hash }); }}
                  style={{ height: ROW_H }}
                  className={`flex items-center cursor-pointer pr-3 ${sel === c.hash ? 'bg-jb-active text-white' : 'hover:bg-jb-hover text-jb-text'}`}
                >
                  {graph && <GraphCell row={graph[i]} hash={c.hash} lanes={laneCount} />}
                  <span className={`truncate min-w-0 ${graph ? '' : 'pl-3'}`} title={c.message}>{c.message}</span>
                  <span className="flex gap-1 ml-2 shrink-0">
                    {badges(c.refs).map((b) => <span key={b.text} className={`px-1.5 rounded text-[11px] ${b.cls}`}>{b.text}</span>)}
                  </span>
                  <span className="flex-1" />
                  <span className="w-48 truncate font-semibold text-jb-text">{c.author}</span>
                  <span className="w-40 text-right text-jb-textDim shrink-0">{fmtDate(c.iso, c.date)}</span>
                </div>
              ); })}
              {vlist.padBottom > 0 && <div style={{ height: vlist.padBottom }} />}
              {more && !loading && <button onClick={loadMore} className="w-full py-1.5 text-[11.5px] text-jb-blue hover:bg-jb-hover">Load more commits</button>}
            </div>
          </div>

          {/* details */}
          <div className="w-80 border-l border-jb-border bg-jb-panel overflow-y-auto shrink-0 flex flex-col">
            {!selected ? (
              <div className="flex-1 flex items-center justify-center text-jb-textDim">Select commit to view changes</div>
            ) : (
              <div className="p-3">
                <div className="text-[13px] font-semibold text-white mb-2 break-words">{selected.message}</div>
                <div className="text-[11.5px] text-jb-textDim space-y-0.5 mb-3">
                  <div>{selected.author}{selected.email ? ` <${selected.email}>` : ''}</div>
                  <div>{fmtDate(selected.iso, selected.date)}</div>
                  <div className="font-mono text-jb-amber">{selected.hash}</div>
                </div>
                <div className="text-[11px] uppercase text-jb-textDim border-t border-jb-border pt-2 mb-1 flex justify-between"><span>Changes</span><span className="normal-case">{details?.stat}</span></div>
                {(details?.files ?? []).map((f, i) => {
                  const fn = f.path.split(/[\\/]/).pop() || f.path;
                  const isDel = f.status === 'D';
                  return (
                    <div
                      key={i}
                      className="group flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-jb-hover cursor-pointer"
                      onClick={() => { if (!isDel) void openFile(joinPath(repo, f.path), fn); else { setDiffLocal(false); setDiffFile(f.path); } }}
                      onDoubleClick={(e) => { e.stopPropagation(); setDiffLocal(false); setDiffFile(f.path); }}
                    >
                      <span className={`text-[10px] font-mono font-bold w-3 text-center shrink-0 ${f.status === 'A' ? 'text-jb-green' : isDel ? 'text-jb-red' : 'text-jb-blue'}`}>{f.status}</span>
                      <span className="shrink-0 w-4 h-4 flex items-center justify-center">{getFileIcon(fn)}</span>
                      <span className={`truncate flex-1 font-mono text-[11px] ${isDel ? 'text-jb-vcsDeleted/85 line-through' : 'text-jb-text group-hover:text-white'}`} title={f.path}>{f.path}</span>
                      <button className="opacity-0 group-hover:opacity-100 text-jb-blue p-0.5 rounded hover:bg-jb-panel" title="Show diff of this commit" onClick={(e) => { e.stopPropagation(); setDiffLocal(false); setDiffFile(f.path); }}><GitCompare className="w-3.5 h-3.5" /></button>
                      <button className="opacity-0 group-hover:opacity-100 text-jb-amber text-[10px] font-semibold px-1 rounded hover:bg-jb-panel" title="Compare with local working copy" onClick={(e) => { e.stopPropagation(); setDiffLocal(true); setDiffFile(f.path); }}>vs Local</button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      <DiffViewerModal
        isOpen={!!diffFile}
        onClose={() => { setDiffFile(null); setDiffLocal(false); }}
        filePath={diffFile}
        fileList={details?.files.map((f) => f.path) || []}
        onNavigateFile={(newPath) => setDiffFile(newPath)}
        refName={diffLocal ? (sel || 'HEAD') : sel ? `${sel}^` : 'HEAD'}
        rightRef={diffLocal ? undefined : sel || undefined}
      />

      {ctx && (
        <GitCommitContextMenu
          ctx={ctx}
          commits={commits}
          gitPost={gitPost}
          onClose={() => setCtx(null)}
        />
      )}
    </div>
  );
};
