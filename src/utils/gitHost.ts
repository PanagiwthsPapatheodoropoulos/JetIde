export interface Remote { name: string; fetchUrl: string; pushUrl: string }
export interface WebBase { base: string; host: string }

export const pickRemote = (remotes: Remote[]): Remote | undefined => remotes.find((r) => r.name === 'origin') ?? remotes[0];

/** git@host:owner/repo.git | ssh://git@host:22/owner/repo | https://host/owner/repo.git -> https://host/owner/repo */
export function webBase(remoteUrl: string): WebBase | null {
  let u = (remoteUrl || '').trim().replace(/^ssh:\/\/([^@/]+@)?([^:/]+)(?::\d+)?\//, 'git@$2:');
  let m = u.match(/^git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/);
  if (m) return { host: m[1], base: `https://${m[1]}/${m[2]}` };
  m = u.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/);
  return m ? { host: m[1], base: `https://${m[1]}/${m[2]}` } : null;
}

const seg = (s: string) => s.split('/').map(encodeURIComponent).join('/');
const kind = (host: string) => (/gitlab/i.test(host) ? 'gitlab' : /bitbucket/i.test(host) ? 'bitbucket' : 'github');

export function pullRequestUrl(w: WebBase, branch: string): string {
  const k = kind(w.host);
  if (k === 'gitlab') return `${w.base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
  if (k === 'bitbucket') return `${w.base}/pull-requests/new?source=${encodeURIComponent(branch)}`;
  return `${w.base}/compare/${seg(branch)}?expand=1`;
}

export function fileUrl(w: WebBase, branch: string, rel: string, line?: number): string {
  const k = kind(w.host);
  if (k === 'gitlab') return `${w.base}/-/blob/${seg(branch)}/${seg(rel)}${line ? `#L${line}` : ''}`;
  if (k === 'bitbucket') return `${w.base}/src/${seg(branch)}/${seg(rel)}${line ? `#lines-${line}` : ''}`;
  return `${w.base}/blob/${seg(branch)}/${seg(rel)}${line ? `#L${line}` : ''}`;
}
