                      {/* Commits list */}
                      {r.enabled && r.commits.length > 0 && (
                        <div className="divide-y divide-jb-border/20 bg-jb-bg/40">
                          {r.commits.map((c) => {
                            const isCommitActive = isSelectedRepo && selectedHash === c.hash;
                            return (
                              <div
                                key={c.hash}
                                onClick={() => {
                                  setSelectedRepoPath(r.path);
                                  setSelectedHash(c.hash);
                                }}
                                className={`flex items-start gap-2 px-3 py-1.5 cursor-pointer text-[11.5px] transition-colors ${
                                  isCommitActive
                                    ? 'bg-jb-selection text-white font-medium'
                                    : 'hover:bg-jb-hover/50 text-jb-text'
                                }`}
                              >
                                <GitCommit className="w-3.5 h-3.5 mt-0.5 text-jb-textDim shrink-0" />
                                <div className="flex-1 min-w-0">
                                  <div className="truncate">{c.message}</div>
                                  <div className="text-[10.5px] text-jb-textDim/70 truncate font-mono">
                                    {c.shortHash} · {c.author} · {c.date}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {r.enabled && !r.loading && r.commits.length === 0 && (
                        <div className="px-4 py-2 text-[11px] text-jb-textDim italic">
                          {isNewBranch ? 'No unpushed commits. Branch will be created on remote.' : 'Nothing to push.'}
                        </div>
                      )}

                      {r.error && (
                        <div className="px-3 py-1.5 text-[11px] text-jb-red bg-red-950/20">
                          {r.error}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right pane: Affected files of the selected commit */}
            <div className="w-[380px] shrink-0 flex flex-col bg-jb-panel">
              <div className="px-3 py-2 border-b border-jb-border bg-jb-sidebar/70 flex items-center justify-between text-[11px] text-jb-textDim font-medium shrink-0">
                <span>Affected Files ({files.length})</span>
                <span className="text-[10.5px] text-jb-textDim/70">Double-click for diff</span>
              </div>
              <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                {files.length === 0 ? (
                  <div className="p-4 text-center text-jb-textDim text-[11.5px]">
                    {selectedHash ? 'No file changes recorded for this commit' : 'Select a commit to view its files'}
                  </div>
                ) : (
                  files.map((f, i) => {
                    const fileName = f.path.split(/[\\/]/).pop() || f.path;
                    return (
                      <div
                        key={i}
                        onDoubleClick={() => {
                          if (activeRepo && selectedHash) {
                            setDiffFile({ path: f.path, hash: selectedHash, repo: activeRepo.path });
                          }
                        }}
                        className="flex items-center gap-2 px-2 py-1 rounded hover:bg-jb-hover cursor-pointer group text-[11.5px]"
                        title={`${f.path} (double click to open diff)`}
                      >
                        <span className={`font-mono font-bold text-[11px] w-3 text-center shrink-0 ${statusCls(f.status)}`}>
                          {f.status}
                        </span>
                        <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                          {getFileIcon(fileName)}
                        </span>
                        <span className="truncate flex-1 text-jb-text group-hover:text-white font-mono text-[11px]">
                          {f.path}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Footer toolbar: options + push buttons */}
          <div className="px-4 py-2.5 border-t border-jb-border bg-jb-sidebar flex items-center justify-between gap-4 shrink-0 text-[11.5px]">
            <div className="flex items-center gap-4 text-jb-textDim">
              {/* Push tags option */}
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
                <input
                  type="checkbox"
                  className="accent-jb-blue rounded"
                  checked={tags !== ''}
                  onChange={(e) => setTags(e.target.checked ? 'current' : '')}
                />
                <span>Push tags</span>
              </label>

              {tags !== '' && (
                <select
                  value={tags}
                  onChange={(e) => setTags(e.target.value as any)}
                  className="bg-jb-bg border border-jb-border rounded px-1.5 py-0.5 text-white text-[11px] outline-none"
                >
                  <option value="current">Current branch only</option>
                  <option value="all">All tags (--tags)</option>
                </select>
              )}

              {/* Run Git Hooks checkbox */}
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
                <input
                  type="checkbox"
                  className="accent-jb-blue rounded"
                  checked={runHooks}
                  onChange={(e) => setRunHooks(e.target.checked)}
                />
                <span>Run Git hooks</span>
              </label>

              {/* Force push checkbox */}
              <label className="flex items-center gap-1.5 cursor-pointer text-jb-amber/90 hover:text-jb-amber">
                <input
                  type="checkbox"
                  className="accent-jb-amber rounded"
                  checked={force}
                  onChange={(e) => {
                    setForce(e.target.checked);
                    if (!e.target.checked) setShowForceConfirm(false);
                  }}
                />
                <span>Force push</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={onClose}
                className="px-3 py-1.5 rounded hover:bg-jb-hover text-jb-text hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                disabled={!anyRepoSelected || anyInvalid || (totalCommitsToPush === 0 && !enabledRepos.some((r) => r.remote && !r.remoteBranches.includes(`${r.remote}/${r.targetBranch}`)))}
                onClick={handlePush}
                className={`px-4 py-1.5 rounded text-white font-medium transition-colors disabled:opacity-40 ${
                  force ? 'bg-amber-600 hover:bg-amber-700' : 'bg-jb-blue hover:bg-blue-600'
                }`}
              >
                {force ? 'Force Push…' : totalCommitsToPush > 0 ? `Push (${totalCommitsToPush})` : 'Push'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Force push warning confirmation dialog */}
      {showForceConfirm && (
        <div className="fixed inset-0 bg-black/75 z-[250] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-jb-panel border border-amber-600/70 rounded-lg p-4 shadow-2xl text-[12px] space-y-3 animate-fade-in">
            <div className="text-amber-400 font-bold text-[13px] flex items-center gap-2">
              <span>⚠</span> Confirm Force Push
            </div>
            <p className="text-jb-text leading-relaxed">
              Force pushing will overwrite the remote branch commit history with your local branch.
              Any commits on the remote that do not exist locally will be lost for other collaborators.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-jb-border">
              <button onClick={() => setShowForceConfirm(false)} className="px-3 py-1 rounded hover:bg-jb-hover text-jb-text">
                Cancel
              </button>
              <button
                onClick={() => {
                  setShowForceConfirm(false);
                  const targets: PushTargetOption[] = enabledRepos.map((r) => ({
                    repo: r.path,
                    remote: r.remote,
                    branch: (r.targetBranch || r.branch || 'HEAD').trim(),
                    force: true,
                    tags,
                    hooks: runHooks,
                  }));
                  onPush(targets);
                }}
                className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold"
              >
                Proceed with Force Push
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Diff viewer modal on double click */}
      {diffFile && (
        <DiffViewerModal
          isOpen={true}
          filePath={diffFile.path}
          repoPath={diffFile.repo}
          refName={`${diffFile.hash}^`}
          rightRef={diffFile.hash}
          onClose={() => setDiffFile(null)}
        />
      )}
    </>
  );
};

