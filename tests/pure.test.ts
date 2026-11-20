import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { regexIsSafe } from '../server/security/safeRegex';
import { webBase, parseGitRemoteHost } from '../src/utils/gitHost';
import { computeGutterChanges } from '../src/utils/blameSync';
import { parseCompilerOutput } from '../src/utils/compilerOutput';
import { monacoOptionsFrom } from '../src/utils/editorSettings';
import { parseGitStatus } from '../server/backendServer';
import { ALWAYS_HIDDEN, HEAVY_DIRS, isExcludedPath } from '../server/fs/excludes';
import { pathVars, fillPath, buildUrl, parseHeaderLines, resolveRequest, toCurl, prettyBody, buildQueryFromDraft } from '../src/utils/endpointClient';
import { cursorContext } from '../src/utils/cursorContext';
import { parseTarget, HttpTestError } from '../server/devtools/httpTester';
import { normPath, mergeEndpoints, type Endpoint } from '../server/devtools/endpointScanners';
import { parseJavaMethodParams, parseTrx, cmakeProjects, dotnetProjects, detectToolchains } from '../server/devtools/devTools';
import { PROJECT_TEMPLATES } from '../server/projects/projectTemplates';
import { LANGUAGE_BLOCK_SNIPPETS } from '../src/utils/monacoLspBridge';
import { addDependencyToBuildFile } from '../server/projects/depEditor';
import { safeEntryPath } from '../server/extensions/extensions';
import { validatePack } from '../src/utils/profiles';
import { shq } from '../server/security/shellQuote';
import { isPrivateAddr } from '../server/lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../server/platform/spawnUtil';

describe('regexIsSafe', () => {
  it('rejects nested quantifiers', () => {
    expect(regexIsSafe('(a+)+')).toBe(false);
    expect(regexIsSafe('(a|aa)+$')).toBe(false);
    expect(regexIsSafe('(.*a){10}')).toBe(false);
    expect(regexIsSafe('^[a-z]+(\\d{3})-x$')).toBe(true);
  });
  it('accepts plain patterns', () => expect(regexIsSafe('foo.*bar')).toBe(true));
});

describe('parseTrx', () => {
  it('parses trx test results', () => {
    const xml = `<TestRun><Results>
      <UnitTestResult testName="App.Test1" outcome="Passed" duration="00:00:01.500" />
      <UnitTestResult testName="App.Test2" outcome="Failed" duration="00:00:00.200">
        <Output><ErrorInfo><Message>assert error</Message><StackTrace>at run()</StackTrace></ErrorInfo></Output>
      </UnitTestResult>
    </Results></TestRun>`;
    const res = parseTrx(xml);
    expect(res).toHaveLength(2);
    expect(res[0].name).toBe('App.Test1');
    expect(res[0].status).toBe('passed');
    expect(res[0].time).toBe(1.5);
    expect(res[1].name).toBe('App.Test2');
    expect(res[1].status).toBe('failed');
    expect(res[1].message).toContain('assert error');
  });
});

describe('resolveSpawn', () => {
  it('escapes percent signs on Windows for cmd/bat files', () => {
    const sp = resolveSpawn('run.bat', ['%TEMP%', 'hello world']);
    if (process.platform === 'win32') {
      expect(sp.verbatim).toBe(true);
      expect(sp.args[3]).toContain('^%"TEMP"^%');
    } else {
      expect(sp.verbatim).toBe(false);
      expect(sp.args).toEqual(['%TEMP%', 'hello world']);
    }
  });
});
describe('webBase', () => {
  it('handles ssh and https remotes', () => {
    expect(webBase('git@github.com:me/repo.git')?.base).toBe('https://github.com/me/repo');
    expect(webBase('https://github.com/me/repo.git')?.base).toBe('https://github.com/me/repo');
  });
});
describe('parseGitRemoteHost', () => {
  it('detects GitHub SSH and HTTPS', () => {
    const ssh = parseGitRemoteHost('git@github.com:facebook/react.git', 'origin');
    expect(ssh).toEqual({
      service: 'github',
      serviceName: 'GitHub',
      host: 'github.com',
      repoSlug: 'facebook/react',
      webUrl: 'https://github.com/facebook/react',
      remoteName: 'origin',
    });
    const https = parseGitRemoteHost('https://github.com/torvalds/linux.git');
    expect(https?.service).toBe('github');
    expect(https?.serviceName).toBe('GitHub');
    expect(https?.repoSlug).toBe('torvalds/linux');
  });

  it('detects GitLab SSH and HTTPS', () => {
    const r = parseGitRemoteHost('git@gitlab.com:gitlab-org/gitlab.git');
    expect(r?.service).toBe('gitlab');
    expect(r?.serviceName).toBe('GitLab');
    expect(r?.repoSlug).toBe('gitlab-org/gitlab');
  });

  it('detects Codeberg', () => {
    const r = parseGitRemoteHost('https://codeberg.org/forgejo/forgejo.git');
    expect(r?.service).toBe('codeberg');
    expect(r?.serviceName).toBe('Codeberg');
    expect(r?.repoSlug).toBe('forgejo/forgejo');
    expect(r?.webUrl).toBe('https://codeberg.org/forgejo/forgejo');
  });

  it('detects Bitbucket', () => {
    const r = parseGitRemoteHost('git@bitbucket.org:atlassian/repo.git');
    expect(r?.service).toBe('bitbucket');
    expect(r?.serviceName).toBe('Bitbucket');
    expect(r?.repoSlug).toBe('atlassian/repo');
  });

  it('detects Azure DevOps SSH and HTTPS', () => {
    const ssh = parseGitRemoteHost('git@ssh.dev.azure.com:v3/myorg/myproject/myrepo');
    expect(ssh?.service).toBe('azure');
    expect(ssh?.serviceName).toBe('Azure DevOps');
    expect(ssh?.repoSlug).toBe('myorg/myproject/myrepo');

    const https = parseGitRemoteHost('https://dev.azure.com/myorg/myproject/_git/myrepo');
    expect(https?.service).toBe('azure');
    expect(https?.serviceName).toBe('Azure DevOps');
    expect(https?.repoSlug).toBe('myorg/myproject/myrepo');
  });

  it('detects SourceHut', () => {
    const r = parseGitRemoteHost('https://git.sr.ht/~user/myrepo');
    expect(r?.service).toBe('sourcehut');
    expect(r?.serviceName).toBe('SourceHut');
    expect(r?.repoSlug).toBe('~user/myrepo');
  });

  it('detects generic self-hosted git server', () => {
    const r = parseGitRemoteHost('https://git.company.net/team/project.git');
    expect(r?.service).toBe('git');
    expect(r?.serviceName).toBe('Company.net');
    expect(r?.repoSlug).toBe('team/project');
  });
});
describe('computeGutterChanges', () => {
  it('marks an appended line as added', () => {
    expect(computeGutterChanges('a\nb', 'a\nb\nc')).toEqual([{ startLine: 3, endLine: 3, type: 'added' }]);
  });
});
describe('parseCompilerOutput', () => {
  it('parses tsc', () => {
    expect(parseCompilerOutput("src/a.ts(12,5): error TS2304: Cannot find name 'x'.")[0]).toMatchObject({ line: 12, col: 5, severity: 'error' });
  });
  it('parses gcc', () => {
    expect(parseCompilerOutput("main.c:7:3: error: expected ';'")[0]).toMatchObject({ line: 7, col: 3, severity: 'error' });
  });
});
