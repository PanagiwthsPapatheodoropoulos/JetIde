export interface Remote { name: string; fetchUrl: string; pushUrl: string }
export interface WebBase { base: string; host: string }

export type GitHostService = 'github' | 'gitlab' | 'codeberg' | 'bitbucket' | 'gitea' | 'forgejo' | 'sourcehut' | 'azure' | 'git';

export interface GitHostDetails {
  service: GitHostService;
  serviceName: string;
  host: string;
  repoSlug: string;
  webUrl: string;
  remoteName: string;
}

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
const kind = (host: string): GitHostService => {
  const h = (host || '').toLowerCase();
  if (h === 'github.com' || h.endsWith('.github.com')) return 'github';
  if (/gitlab/i.test(h)) return 'gitlab';
  if (h === 'codeberg.org' || /codeberg/i.test(h)) return 'codeberg';
  if (h === 'bitbucket.org' || /bitbucket/i.test(h)) return 'bitbucket';
  if (/forgejo/i.test(h)) return 'forgejo';
  if (/gitea/i.test(h)) return 'gitea';
  if (h === 'sr.ht' || h.endsWith('.sr.ht') || h === 'sourcehut.org') return 'sourcehut';
  if (h.includes('azure.com') || h.includes('visualstudio.com')) return 'azure';
  return 'git';
};

export function parseGitRemoteHost(remoteUrl: string, remoteName: string = 'origin'): GitHostDetails | null {
  if (!remoteUrl || typeof remoteUrl !== 'string') return null;
  const raw = remoteUrl.trim();
  if (!raw) return null;

  // Azure DevOps SSH: git@ssh.dev.azure.com:v3/org/project/repo
  const azureSsh = raw.match(/^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/(.+?)(?:\.git)?\/?$/);
  if (azureSsh) {
    const org = azureSsh[1], project = azureSsh[2], repo = azureSsh[3];
    return {
      service: 'azure',
      serviceName: 'Azure DevOps',
      host: 'dev.azure.com',
      repoSlug: `${org}/${project}/${repo}`,
      webUrl: `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`,
      remoteName,
    };
  }

  // Azure DevOps HTTPS: https://(user@)?dev.azure.com/org/project/_git/repo
  const azureHttps = raw.match(/^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/(.+?)(?:\.git)?\/?$/);
  if (azureHttps) {
    const org = azureHttps[1], project = azureHttps[2], repo = azureHttps[3];
    return {
      service: 'azure',
      serviceName: 'Azure DevOps',
      host: 'dev.azure.com',
      repoSlug: `${org}/${project}/${repo}`,
      webUrl: `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`,
      remoteName,
    };
  }

  // Visual Studio Team Services: https://org.visualstudio.com/project/_git/repo
  const vstsHttps = raw.match(/^https?:\/\/(?:[^@/]+@)?([^.]+)\.visualstudio\.com\/([^/]+)\/_git\/(.+?)(?:\.git)?\/?$/);
  if (vstsHttps) {
    const org = vstsHttps[1], project = vstsHttps[2], repo = vstsHttps[3];
    return {
      service: 'azure',
      serviceName: 'Azure DevOps',
      host: `${org}.visualstudio.com`,
      repoSlug: `${org}/${project}/${repo}`,
      webUrl: `https://${encodeURIComponent(org)}.visualstudio.com/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`,
      remoteName,
    };
  }

  // SourceHut: git@git.sr.ht:~user/repo or https://git.sr.ht/~user/repo
  const srht = raw.match(/^(?:git@|https?:\/\/(?:[^@/]+@)?)git\.sr\.ht[:/](~[^/]+)\/(.+?)(?:\.git)?\/?$/);
  if (srht) {
    return {
      service: 'sourcehut',
      serviceName: 'SourceHut',
      host: 'sr.ht',
      repoSlug: `${srht[1]}/${srht[2]}`,
      webUrl: `https://git.sr.ht/${srht[1]}/${srht[2]}`,
      remoteName,
    };
  }

  const w = webBase(raw);
  if (!w) return null;

  const host = w.host.toLowerCase();
  let slug = '';
  try {
    const parsed = new URL(w.base);
    slug = decodeURIComponent(parsed.pathname).replace(/^\/+/, '').replace(/\/+$/, '');
  } catch {
    const idx = w.base.indexOf(w.host);
    if (idx !== -1) slug = w.base.slice(idx + w.host.length).replace(/^\/+/, '').replace(/\/+$/, '');
  }

  const s = kind(host);
  let serviceName = host.replace(/^git\./i, '');

  switch (s) {
    case 'github':
      serviceName = 'GitHub';
      break;
    case 'gitlab':
      serviceName = 'GitLab';
      break;
    case 'codeberg':
      serviceName = 'Codeberg';
      break;
    case 'bitbucket':
      serviceName = 'Bitbucket';
      break;
    case 'forgejo':
      serviceName = 'Forgejo';
      break;
    case 'gitea':
      serviceName = 'Gitea';
      break;
    case 'sourcehut':
      serviceName = 'SourceHut';
      break;
    case 'azure':
      serviceName = 'Azure DevOps';
      break;
    default:
      if (serviceName.length > 0) {
        serviceName = serviceName.charAt(0).toUpperCase() + serviceName.slice(1);
      } else {
        serviceName = 'Git Remote';
      }
      break;
  }

  return {
    service: s,
    serviceName,
    host: w.host,
    repoSlug: slug || host,
    webUrl: w.base,
    remoteName,
  };
}

export function pullRequestUrl(w: WebBase, branch: string): string {
  const k = kind(w.host);
  if (k === 'gitlab') return `${w.base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
  if (k === 'bitbucket') return `${w.base}/pull-requests/new?source=${encodeURIComponent(branch)}`;
  if (k === 'codeberg' || k === 'gitea' || k === 'forgejo') return `${w.base}/compare/${encodeURIComponent(branch)}`;
  return `${w.base}/compare/${seg(branch)}?expand=1`;
}

export function fileUrl(w: WebBase, branch: string, rel: string, line?: number): string {
  const k = kind(w.host);
  if (k === 'gitlab') return `${w.base}/-/blob/${seg(branch)}/${seg(rel)}${line ? `#L${line}` : ''}`;
  if (k === 'bitbucket') return `${w.base}/src/${seg(branch)}/${seg(rel)}${line ? `#lines-${line}` : ''}`;
  if (k === 'codeberg' || k === 'gitea' || k === 'forgejo') return `${w.base}/src/branch/${seg(branch)}/${seg(rel)}${line ? `#L${line}` : ''}`;
  return `${w.base}/blob/${seg(branch)}/${seg(rel)}${line ? `#L${line}` : ''}`;
}
