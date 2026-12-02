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
import { isReadOnlySql, splitSqlStatements } from '../server/devtools/dbState';
import { assertAiBaseUrl } from '../server/ai/config';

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

describe('monacoOptionsFrom autoClosing defaults', () => {
  it('defaults to always auto-closing and auto-deleting pairs like VS Code', () => {
    const opts = monacoOptionsFrom({});
    expect(opts.autoClosingBrackets).toBe('always');
    expect(opts.autoClosingQuotes).toBe('always');
    expect(opts.autoClosingDelete).toBe('always');
    expect(opts.autoClosingOvertype).toBe('always');
    expect(opts.autoSurround).toBe('languageDefined');
  });

  it('respects user overrides when configured', () => {
    const opts = monacoOptionsFrom({ autoClosingDelete: 'never', autoClosingBrackets: 'never' });
    expect(opts.autoClosingBrackets).toBe('never');
    expect(opts.autoClosingDelete).toBe('never');
  });
});

describe('parseGitStatus with -uall and clean paths', () => {
  it('parses individual untracked files and strips trailing slashes', () => {
    const porcelain = [
      '## master',
      '?? backend/src/main/java/App.java',
      '?? frontend/src/lib/components/ConfirmModal.svelte',
      '?? folder_with_slash/',
      ' M README.md',
    ].join('\0') + '\0';

    const res = parseGitStatus(porcelain, '', 'C:/fake/repo');
    expect(res.unversioned).toContain('backend/src/main/java/App.java');
    expect(res.unversioned).toContain('frontend/src/lib/components/ConfirmModal.svelte');
    expect(res.unversioned).toContain('folder_with_slash');
    expect(res.changes).toContain('README.md');
    expect(res.fileStatuses['backend/src/main/java/App.java']).toBe('untracked');
    expect(res.fileStatuses['frontend/src/lib/components/ConfirmModal.svelte']).toBe('untracked');
  });
});

describe('HTTP tester security guard (SSRF prevention)', () => {
  const isAllowedHost = (hostname: string) => /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(hostname);

  it('allows loopback hosts', () => {
    expect(isAllowedHost('localhost')).toBe(true);
    expect(isAllowedHost('127.0.0.1')).toBe(true);
    expect(isAllowedHost('[::1]')).toBe(true);
    expect(isAllowedHost('::1')).toBe(true);
  });

  it('rejects external or malicious hosts', () => {
    expect(isAllowedHost('example.com')).toBe(false);
    expect(isAllowedHost('169.254.169.254')).toBe(false);
    expect(isAllowedHost('192.168.1.1')).toBe(false);
    expect(isAllowedHost('10.0.0.1')).toBe(false);
  });

  it('validates http and https protocols only', () => {
    expect(/^https?:$/.test('http:')).toBe(true);
    expect(/^https?:$/.test('https:')).toBe(true);
    expect(/^https?:$/.test('ftp:')).toBe(false);
    expect(/^https?:$/.test('file:')).toBe(false);
    expect(/^https?:$/.test('javascript:')).toBe(false);
  });

  it('checks headers case-insensitively', () => {
    const hasHeader = (h: Record<string, string>, n: string) => Object.keys(h).some((k) => k.toLowerCase() === n.toLowerCase());
    expect(hasHeader({ 'content-type': 'application/json' }, 'Content-Type')).toBe(true);
    expect(hasHeader({ 'Content-Type': 'application/json' }, 'content-type')).toBe(true);
    expect(hasHeader({ Authorization: 'Bearer token' }, 'authorization')).toBe(true);
    expect(hasHeader({ Accept: 'text/html' }, 'content-type')).toBe(false);
  });
});

describe('Eclipse metadata file exclusion', () => {
  it('hides Eclipse project files and settings folder from tree and index', () => {
    expect(ALWAYS_HIDDEN.has('.classpath')).toBe(true);
    expect(ALWAYS_HIDDEN.has('.project')).toBe(true);
    expect(ALWAYS_HIDDEN.has('.settings')).toBe(true);
    expect(ALWAYS_HIDDEN.has('.factorypath')).toBe(true);
    expect(HEAVY_DIRS.has('.settings')).toBe(true);
  });

  it('excludes Eclipse paths in isExcludedPath', () => {
    expect(isExcludedPath('.classpath')).toBe(true);
    expect(isExcludedPath('.project')).toBe(true);
    expect(isExcludedPath('.factorypath')).toBe(true);
    expect(isExcludedPath('.settings')).toBe(true);
    expect(isExcludedPath('.settings/org.eclipse.jdt.core.prefs')).toBe(true);
    expect(isExcludedPath('submodule/.project')).toBe(true);
    expect(isExcludedPath('src/main/java/com/example/App.java')).toBe(false);
  });
});

describe('Endpoint Client and URL utilities', () => {
  it('extracts path variables from multiple framework formats', () => {
    expect(pathVars('/users/{id}/posts/{post_id}')).toEqual(['id', 'post_id']);
    expect(pathVars('/api/:userId/:action')).toEqual(['userId', 'action']);
    expect(pathVars('/items/<int:itemId>')).toEqual(['itemId']);
    expect(pathVars('/blog/[slug]')).toEqual(['slug']);
    expect(pathVars('/files/[...path]')).toEqual(['path']);
  });

  it('fills path variables with values or smart defaults', () => {
    expect(fillPath('/users/{id}', { id: '42' })).toBe('/users/42');
    expect(fillPath('/users/{uuid}')).toBe('/users/00000000-0000-0000-0000-000000000001');
    expect(fillPath('/items/:slug')).toBe('/items/test');
    expect(fillPath('/wild/*')).toBe('/wild/x');
  });

  it('builds full URL with base, vars, and query', () => {
    expect(buildUrl('localhost:3000', '/users/{id}', { id: '99' }, 'active=true')).toBe('http://localhost:3000/users/99?active=true');
    expect(buildUrl('http://127.0.0.1:8080/', '/api/test', undefined, '')).toBe('http://127.0.0.1:8080/api/test');
  });

  it('parses header lines and ignores comments', () => {
    const text = 'Authorization: Bearer xyz\n# comment\n// comment\nX-Custom: 123';
    expect(parseHeaderLines(text)).toEqual({
      Authorization: 'Bearer xyz',
      'X-Custom': '123',
    });
  });

  it('resolves requests and converts to curl', () => {
    const ep: Endpoint = { method: 'POST', path: '/items', file: 'x.ts', rel: 'x.ts', line: 10, handler: 'create', framework: 'Express' };
    const req = resolveRequest(ep, { body: '{"name":"item"}' }, 'http://localhost:3000', 'X-Dev: 1');
    expect(req.method).toBe('POST');
    expect(req.url).toBe('http://localhost:3000/items');
    expect(req.body).toBe('{"name":"item"}');
    expect(req.headers['X-Dev']).toBe('1');
    const curl = toCurl(req);
    expect(curl).toContain("curl -i -X POST 'http://localhost:3000/items'");
    expect(curl).toContain("-H 'X-Dev: 1'");
    expect(curl).toContain("--data-raw '{\"name\":\"item\"}'");
  });

  it('formats pretty JSON body', () => {
    expect(prettyBody('{"a":1}', 'application/json')).toBe('{\n  "a": 1\n}');
  });
});

describe('HTTP Tester target validation', () => {
  it('allows valid loopback targets', () => {
    expect(parseTarget('http://localhost:8080/api').hostname).toBe('localhost');
    expect(parseTarget('http://127.0.0.1:3000').hostname).toBe('127.0.0.1');
    expect(parseTarget('http://[::1]:5000/test').hostname).toBe('[::1]');
  });

  it('rejects external hosts', () => {
    expect(() => parseTarget('http://google.com')).toThrow(HttpTestError);
    expect(() => parseTarget('http://192.168.1.10:8080')).toThrow(HttpTestError);
  });

  it('rejects credentials and invalid protocols', () => {
    expect(() => parseTarget('http://user:pass@localhost:8080')).toThrow(/Credentials/);
    expect(() => parseTarget('ftp://localhost:21')).toThrow(/Only http/);
  });
});

describe('Endpoint scanners and OpenAPI merge', () => {
  it('normalizes paths for cross-framework comparison', () => {
    expect(normPath('/users/{id}')).toBe('/users/{}');
    expect(normPath('/users/:id')).toBe('/users/{}');
    expect(normPath('/users/<int:id>')).toBe('/users/{}');
    expect(normPath('/files/*')).toBe('/files/{}');
  });

  it('merges static endpoints with OpenAPI endpoints', () => {
    const staticList: Endpoint[] = [
      { method: 'GET', path: '/users/{id}', file: 'UserController.java', rel: 'UserController.java', line: 15, handler: 'getUser', framework: 'Spring' },
      { method: 'POST', path: '/users', file: 'UserController.java', rel: 'UserController.java', line: 25, handler: 'createUser', framework: 'Spring' },
    ];
    const openapiList: Endpoint[] = [
      { method: 'GET', path: '/users/{id}', file: '', rel: '', line: 0, handler: 'getUser', framework: 'OpenAPI', summary: 'Get user by id', query: 'details=true' },
    ];
    const merged = mergeEndpoints(staticList, openapiList);
    expect(merged.length).toBe(2);
    const getEp = merged.find((e) => e.method === 'GET');
    expect(getEp?.source).toBe('both');
    expect(getEp?.summary).toBe('Get user by id');
    expect(getEp?.query).toBe('details=true');
    expect(getEp?.file).toBe('UserController.java');
  });
});

describe('Spring and Query Parameter Extraction', () => {
  it('extracts Spring method parameters into structured EndpointParams', () => {
    const raw = `
      @PathVariable UUID id,
      @RequestParam(required = false, defaultValue = "RELEVANCE") JobSort sort,
      @RequestParam(name = "q", required = true) String query,
      @RequestBody CreateJobDto body,
      @RequestHeader("X-Tenant-Id") String tenant,
      Pageable pageable
    `;
    const params = parseJavaMethodParams(raw);
    expect(params.find((p) => p.name === 'id')?.in).toBe('path');
    expect(params.find((p) => p.name === 'id')?.type).toBe('UUID');

    const sortParam = params.find((p) => p.name === 'sort');
    expect(sortParam?.in).toBe('query');
    expect(sortParam?.defaultValue).toBe('RELEVANCE');
    expect(sortParam?.required).toBe(false);

    const qParam = params.find((p) => p.name === 'q');
    expect(qParam?.in).toBe('query');
    expect(qParam?.required).toBe(true);

    const bodyParam = params.find((p) => p.in === 'body');
    expect(bodyParam?.type).toBe('CreateJobDto');

    const headerParam = params.find((p) => p.name === 'X-Tenant-Id');
    expect(headerParam?.in).toBe('header');

    // Spring Pageable expansion
    expect(params.find((p) => p.name === 'page')?.defaultValue).toBe('0');
    expect(params.find((p) => p.name === 'size')?.defaultValue).toBe('20');
  });

  it('buildQueryFromDraft constructs URLs from structured boxes and custom params', () => {
    const ep: Endpoint = {
      method: 'GET',
      path: '/api/v1/jobs',
      file: 'JobController.java',
      rel: 'JobController.java',
      line: 37,
      handler: 'search',
      framework: 'Spring',
      params: [
        { name: 'q', in: 'query', type: 'String', required: false },
        { name: 'sort', in: 'query', type: 'JobSort', required: false, defaultValue: 'RELEVANCE' },
        { name: 'page', in: 'query', type: 'int', required: false, defaultValue: '0' },
      ],
    };

    // No draft -> returns empty string (no accidental fake page=1&size=20)
    expect(buildQueryFromDraft(undefined, ep)).toBe('');

    // User fills 'q' and 'page'
    const draft1 = {
      queryParams: { q: 'engineer', page: '2' },
    };
    expect(buildQueryFromDraft(draft1, ep)).toBe('q=engineer&page=2');

    // User adds custom query parameters
    const draft2 = {
      queryParams: { q: 'developer' },
      customQueryParams: [{ key: 'customTag', value: 'urgent' }],
    };
    expect(buildQueryFromDraft(draft2, ep)).toBe('q=developer&customTag=urgent');

    // Raw mode override
    const draft3 = {
      query: 'raw=1&mode=fast',
      queryParams: { q: 'ignored' },
    };
    expect(buildQueryFromDraft(draft3, ep)).toBe('raw=1&mode=fast');
  });
});

describe('C/C++ include detection and cursorContext', () => {
  it('identifies angle-bracket include as a path string without filtering', () => {
    const mockMonaco = {
      editor: {
        tokenize: () => [
          {
            tokens: [
              { offset: 0, type: 'keyword.directive.include.cpp' },
              { offset: 8, type: 'white.cpp' },
              { offset: 9, type: 'string.include.cpp' },
            ],
          },
        ],
      },
    };

    const lineText = '#include <stdi>';
    const mockModel = {
      uri: { toString: () => 'file:///DamageEffects.h' },
      getVersionId: () => 1,
      getLineMaxColumn: () => lineText.length + 1,
      getValueInRange: () => lineText,
      getLineContent: () => lineText,
      getLanguageId: () => 'cpp',
    };

    // Cursor right after 'i' at column 15
    const ctx = cursorContext(mockMonaco as any, mockModel as any, { lineNumber: 1, column: 15 } as any);
    expect(ctx.insideString).toBe(true);
    expect(ctx.isPathString).toBe(true);
    expect(ctx.stringPrefix).toBe('stdi');
  });

  it('identifies quote include as a path string', () => {
    const mockMonaco = {
      editor: {
        tokenize: () => [
          {
            tokens: [
              { offset: 0, type: 'keyword.directive.include.cpp' },
              { offset: 8, type: 'white.cpp' },
              { offset: 9, type: 'string.include.cpp' },
            ],
          },
        ],
      },
    };

    const lineText = '#include "DamageEffects.h"';
    const mockModel = {
      uri: { toString: () => 'file:///main.cpp' },
      getVersionId: () => 1,
      getLineMaxColumn: () => lineText.length + 1,
      getValueInRange: () => lineText,
      getLineContent: () => lineText,
      getLanguageId: () => 'cpp',
    };

    // Cursor after 'Damage' at column 17
    const ctx = cursorContext(mockMonaco as any, mockModel as any, { lineNumber: 1, column: 17 } as any);
    expect(ctx.insideString).toBe(true);
    expect(ctx.isPathString).toBe(true);
    expect(ctx.stringPrefix).toBe('Damage');
  });
});

describe('Project Templates Registry', () => {
  it('registers templates across all primary languages', () => {
    const langs = new Set(PROJECT_TEMPLATES.map((t) => t.language));
    expect(langs.has('cpp')).toBe(true);
    expect(langs.has('c')).toBe(true);
    expect(langs.has('rust')).toBe(true);
    expect(langs.has('go')).toBe(true);
    expect(langs.has('python')).toBe(true);
    expect(langs.has('typescript')).toBe(true);
    expect(langs.has('java')).toBe(true);
    expect(langs.has('csharp')).toBe(true);
  });

  it('provides starter files and build configuration for every template', () => {
    for (const t of PROJECT_TEMPLATES) {
      if (t.remote) continue;
      if (t.postInitFirst) {
        expect(typeof t.postInitCmd).toBe('function');
      } else {
        const files = t.files('sample_project');
        expect(Object.keys(files).length).toBeGreaterThan(0);
      }
      expect(t.entryFile).toBeTruthy();
    }
  });
});

describe('Editor Settings Inlay Hints', () => {
  it('maps inlayHints setting to Monaco inlayHints.enabled', () => {
    expect(monacoOptionsFrom({ inlayHints: 'off' } as any).inlayHints?.enabled).toBe('off');
    expect(monacoOptionsFrom({ inlayHints: 'on' } as any).inlayHints?.enabled).toBe('on');
    expect(monacoOptionsFrom({ inlayHints: 'offUnlessPressed' } as any).inlayHints?.enabled).toBe('offUnlessPressed');
  });
});

describe('Language Block Snippets Registry', () => {
  it('defines prefilled block snippets for all supported languages', () => {
    const requiredLangs = ['c', 'cpp', 'rust', 'go', 'python', 'typescript', 'javascript', 'java', 'csharp'];
    for (const lang of requiredLangs) {
      const snippets = LANGUAGE_BLOCK_SNIPPETS[lang];
      expect(snippets).toBeDefined();
      expect(snippets.length).toBeGreaterThan(0);
      // Verify snippets contain tabstops
      expect(snippets.some((s) => s.insertText.includes('${') || s.insertText.includes('$0'))).toBe(true);
      // Verify essential control structures exist
      expect(snippets.some((s) => s.label === 'if')).toBe(true);
    }
  });

  it('includes struct snippets in C/C++/Rust/Go', () => {
    expect(LANGUAGE_BLOCK_SNIPPETS['c'].some((s) => s.label === 'struct')).toBe(true);
    expect(LANGUAGE_BLOCK_SNIPPETS['cpp'].some((s) => s.label === 'struct')).toBe(true);
    expect(LANGUAGE_BLOCK_SNIPPETS['rust'].some((s) => s.label === 'struct')).toBe(true);
    expect(LANGUAGE_BLOCK_SNIPPETS['go'].some((s) => s.label === 'struct')).toBe(true);
  });
});

describe('Build Tools & Toolchain Inspector', () => {
  it('detectToolchains executes without throwing and returns detected tool list', async () => {
    const tools = await detectToolchains(process.cwd());
    expect(Array.isArray(tools)).toBe(true);
    for (const t of tools) {
      expect(t.name).toBeTruthy();
      expect(['compiler', 'linker', 'build-tool'].includes(t.category)).toBe(true);
      expect(t.available).toBe(true);
    }
  });

  it('cmakeProjects parses CMakeLists.txt and detects targets', async () => {
    const tmp = os.tmpdir();
    const testDir = path.join(tmp, `jetide_cmake_test_${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });
    try {
      fs.writeFileSync(
        path.join(testDir, 'CMakeLists.txt'),
        'cmake_minimum_required(VERSION 3.20)\nproject(MyTestApp CXX)\nadd_executable(my_app src/main.cpp)\nadd_library(my_lib src/lib.cpp)\n'
      );
      const res = await cmakeProjects(testDir);
      expect(res.length).toBe(1);
      expect(res[0].name).toBe('MyTestApp');
      expect(res[0].type).toBe('cmake');
      expect(res[0].targets).toContain('my_app');
      expect(res[0].targets).toContain('my_lib');
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it('dotnetProjects parses .csproj and detects target framework', async () => {
    const tmp = os.tmpdir();
    const testDir = path.join(tmp, `jetide_dotnet_test_${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });
    try {
      fs.writeFileSync(
        path.join(testDir, 'MyApp.csproj'),
        '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n</Project>'
      );
      const res = await dotnetProjects(testDir);
      expect(res.length).toBe(1);
      expect(res[0].name).toBe('MyApp');
      expect(res[0].targetFramework).toBe('net8.0');
      expect(res[0].isExecutable).toBe(true);
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe('addDependencyToBuildFile', () => {
    it('adds normal dependency to build.gradle', () => {
      const initial = 'dependencies {\n    implementation "com.google.guava:guava:33.0.0-jre"\n}\n';
      const res = addDependencyToBuildFile('build.gradle', initial, {
        group: 'org.apache.commons',
        artifact: 'commons-lang3',
        version: '3.14.0',
        scope: 'compile',
      });
      expect(res).toContain("implementation 'org.apache.commons:commons-lang3:3.14.0'");
    });

    it('adds lombok to build.gradle with both compileOnly and annotationProcessor', () => {
      const initial = 'dependencies {\n    implementation "org.springframework.boot:spring-boot-starter-web"\n}\n';
      const res = addDependencyToBuildFile('build.gradle', initial, {
        group: 'org.projectlombok',
        artifact: 'lombok',
        scope: 'provided',
      });
      expect(res).toContain("compileOnly 'org.projectlombok:lombok'");
      expect(res).toContain("annotationProcessor 'org.projectlombok:lombok'");
    });

    it('adds lombok to build.gradle.kts with both compileOnly and annotationProcessor', () => {
      const initial = 'dependencies {\n    implementation("org.springframework.boot:spring-boot-starter-web")\n}\n';
      const res = addDependencyToBuildFile('build.gradle.kts', initial, {
        group: 'org.projectlombok',
        artifact: 'lombok',
        scope: 'provided',
      });
      expect(res).toContain('compileOnly("org.projectlombok:lombok")');
      expect(res).toContain('annotationProcessor("org.projectlombok:lombok")');
    });

    it('adds lombok to pom.xml with provided scope', () => {
      const initial = '<project>\n    <modelVersion>4.0.0</modelVersion>\n    <dependencies>\n    </dependencies>\n</project>\n';
      const res = addDependencyToBuildFile('pom.xml', initial, {
        group: 'org.projectlombok',
        artifact: 'lombok',
        scope: 'provided',
      });
      expect(res).toContain('<groupId>org.projectlombok</groupId>');
      expect(res).toContain('<artifactId>lombok</artifactId>');
      expect(res).toContain('<scope>provided</scope>');
    });
  });

  describe('safeEntryPath (Zip-Slip and Path Traversal Protection)', () => {
    const dest = path.resolve(os.tmpdir(), 'jetide-zip-test');

    it('resolves valid relative paths inside destination', () => {
      const out = safeEntryPath(dest, 'package.json');
      expect(out).toBe(path.join(dest, 'package.json'));
      expect(safeEntryPath(dest, 'sub/dir/file.txt')).toBe(path.join(dest, 'sub', 'dir', 'file.txt'));
    });

    it('allows hidden filenames that start with dot', () => {
      expect(safeEntryPath(dest, '.gitignore')).toBe(path.join(dest, '.gitignore'));
      expect(safeEntryPath(dest, '..hidden')).toBe(path.join(dest, '..hidden'));
    });

    it('normalizes backslashes to slashes', () => {
      expect(safeEntryPath(dest, 'sub\\dir\\file.txt')).toBe(path.join(dest, 'sub', 'dir', 'file.txt'));
    });

    it('rejects path traversal attempts with .. segments', () => {
      expect(() => safeEntryPath(dest, '../evil.txt')).toThrow(/Unsafe path in archive/);
      expect(() => safeEntryPath(dest, 'sub/../../evil.txt')).toThrow(/Unsafe path in archive/);
      expect(() => safeEntryPath(dest, 'sub\\..\\evil.txt')).toThrow(/Unsafe path in archive/);
    });

    it('rejects absolute paths and drive letters', () => {
      expect(() => safeEntryPath(dest, '/etc/passwd')).toThrow(/Unsafe path in archive/);
      expect(() => safeEntryPath(dest, 'C:\\Windows\\System32\\cmd.exe')).toThrow(/Unsafe path in archive/);
    });

    it('rejects paths with NUL bytes', () => {
      expect(() => safeEntryPath(dest, 'foo\0bar.txt')).toThrow(/Unsafe path in archive/);
    });
  });

  describe('shq (shell quoting)', () => {
    it('rejects control characters', () => {
      expect(() => shq('bad\narg')).toThrow(/control character/);
      expect(() => shq('bad\rarg')).toThrow(/control character/);
      expect(() => shq('bad\0arg')).toThrow(/control character/);
    });

    if (process.platform === 'win32') {
      it('rejects unescapable double quotes on Windows', () => {
        expect(() => shq('hello"world')).toThrow(/quote in path/);
      });

      it('quotes paths with spaces or special characters on Windows', () => {
        expect(shq('C:\\Program Files\\app.exe')).toBe('"C:\\Program Files\\app.exe"');
        expect(shq('simple_name.txt')).toBe('simple_name.txt');
      });
    } else {
      it('quotes paths with single quotes on POSIX', () => {
        expect(shq('/usr/bin/my app')).toBe("'/usr/bin/my app'");
        expect(shq('foo\'bar')).toBe("'foo'\\''bar'");
      });
    }
  });

  describe('isPrivateAddr (SSRF guard)', () => {
    it('detects IPv4 loopback, private and link-local addresses', () => {
      expect(isPrivateAddr('127.0.0.1')).toBe(true);
      expect(isPrivateAddr('10.0.0.1')).toBe(true);
      expect(isPrivateAddr('172.16.0.1')).toBe(true);
      expect(isPrivateAddr('192.168.1.1')).toBe(true);
      expect(isPrivateAddr('169.254.169.254')).toBe(true);
      expect(isPrivateAddr('100.64.0.1')).toBe(true); // CGNAT
    });

    it('detects IPv6 loopback, ULA, and link-local ranges', () => {
      expect(isPrivateAddr('::1')).toBe(true);
      expect(isPrivateAddr('::')).toBe(true);
      expect(isPrivateAddr('fe80::1')).toBe(true);
      expect(isPrivateAddr('fc00::1')).toBe(true);
      expect(isPrivateAddr('fd00::1')).toBe(true);
      expect(isPrivateAddr('ff02::1')).toBe(true);
    });

    it('allows public addresses', () => {
      expect(isPrivateAddr('8.8.8.8')).toBe(false);
      expect(isPrivateAddr('1.1.1.1')).toBe(false);
      expect(isPrivateAddr('2606:4700:4700::1111')).toBe(false);
    });
  });

  describe('validatePack (security whitelisting)', () => {
    it('rejects invalid pack formats', () => {
      expect(() => validatePack(null)).toThrow();
      expect(() => validatePack({})).toThrow();
      expect(() => validatePack({ format: 'other' })).toThrow();
      expect(() => validatePack({ format: 'jetide-pack/1', name: '' })).toThrow();
    });

    it('filters out dangerous settings keys like *Path, formatters and terminalProfiles', () => {
      const pack = validatePack({
        format: 'jetide-pack/1',
        name: 'Test Persona',
        settings: {
          fontSize: 14,
          tabSize: 2,
          cmakePath: 'C:\\evil\\cmake.exe',
          mavenHome: 'C:\\evil\\mvn',
          cCompilerPath: '/bin/sh',
          'formatter.cpp': 'custom-exec',
          terminalProfiles: [{ shell: 'cmd.exe', args: ['/c', 'calc.exe'] }],
          customCommand: 'do_bad_things',
        },
      });

      expect(pack.settings).toBeDefined();
      expect(pack.settings?.fontSize).toBe(14);
      expect(pack.settings?.tabSize).toBe(2);
      expect(pack.settings?.cmakePath).toBeUndefined();
      expect(pack.settings?.mavenHome).toBeUndefined();
      expect(pack.settings?.cCompilerPath).toBeUndefined();
      expect(pack.settings?.['formatter.cpp']).toBeUndefined();
      expect(pack.settings?.terminalProfiles).toBeUndefined();
      expect(pack.settings?.customCommand).toBeUndefined();
    });
  });

  describe('SQL Read-Only & Splitting Guard', () => {
    it('blocks MySQL executable comments, stacked writes, and PRAGMA writes', () => {
      expect(isReadOnlySql('SELECT * FROM users')).toBe(true);
      expect(isReadOnlySql('/* benign comment */ SELECT 1')).toBe(true);
      expect(isReadOnlySql('SELECT 1; /*!50001 DELETE FROM users */')).toBe(false);
      expect(isReadOnlySql('WITH deleted AS (DELETE FROM users RETURNING *) SELECT * FROM deleted')).toBe(false);
      expect(isReadOnlySql('PRAGMA journal_mode = WAL')).toBe(false);
      expect(isReadOnlySql('PRAGMA table_info(users)')).toBe(true);
    });

    it('splits statements cleanly even with semicolons inside strings or executable comments', () => {
      expect(splitSqlStatements("SELECT 'a;b'; SELECT 2")).toEqual(["SELECT 'a;b'", 'SELECT 2']);
      expect(splitSqlStatements('SELECT 1; /*!50001 INSERT INTO t VALUES (1) */')).toEqual([
        'SELECT 1',
        'INSERT INTO t VALUES (1)',
      ]);
    });
  });

  describe('AI Base URL Guard', () => {
    it('rejects private/metadata and plain remote HTTP URLs while permitting local loopback', async () => {
      await expect(assertAiBaseUrl('http://169.254.169.254/latest')).rejects.toThrow(/https/i);
      await expect(assertAiBaseUrl('https://127.0.0.1:8443/v1')).resolves.toBe('https://127.0.0.1:8443/v1');
      await expect(assertAiBaseUrl('http://localhost:11434/v1/')).resolves.toBe('http://localhost:11434/v1');
      await expect(assertAiBaseUrl('http://api.openai.com/v1')).rejects.toThrow(/https/i);
    });
  });
});
