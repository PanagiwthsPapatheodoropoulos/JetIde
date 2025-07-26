import * as fs from 'fs';
import type * as http from 'http';
import * as path from 'path';
import { detectPythonInterpreter } from '../lspBootstrap/lspBootstrap';
import { restartLanguageServers, warmupWorkspace, refreshServerSettings, reloadBuildProject } from '../lsp/lspManager';
import { fetchText } from '../extensions/themeManager';
import { scanEndpoints, mergeEndpoints, type Endpoint } from './endpointScanners';
import { runHttpTest, detectBaseUrls, discoverOpenApi } from './httpTester';
import { mavenTagNames, htmlTagNamesFromTypes, pythonBuiltinsInfo, jsxAttributeNames } from '../languageEngine/symbolSources';
import { MAVEN_PHASES, send, type DevCtx } from './common';
import { mavenProjects, gradleProjects, cargoProjects, goProjects, cmakeProjects, dotnetProjects, detectToolchains } from './buildProjects';
import { clearSpringCache, springEndpoints, jsEndpoints, gutterInfo } from './endpointsAndGutter';
import { selectedPython, saveSelectedPython, probePython, listPythons } from './pythonEnvs';
import { discoverTests, runTests, streamTests, resolveTestTarget } from './testRunner';
import { connHints, connSecrets, resolveDbTarget, withDatabase } from './dbState';
import { runContainerAction } from './dbDocker';
import { runDb, runDbTransaction, introspect, keySql } from './dbExecution';
import { detectConnections, diagnoseDb } from './dbConnections';
import { latestCrates } from './crates';

// ============================ HTTP ============================
async function handleBuildAndEndpoints(pathname: string, q: URLSearchParams, getBody: () => Promise<any>, res: http.ServerResponse, ctx: DevCtx): Promise<boolean | undefined> {
  switch (pathname) {
    case '/api/dev/build/projects': {
      const dir = ctx.trust(q.get('path'), 'inspect');
      const [cargo, go, cmake, dotnet, toolchains] = await Promise.all([
        cargoProjects(dir),
        goProjects(dir),
        cmakeProjects(dir),
        dotnetProjects(dir),
        detectToolchains(dir),
      ]);
      return send(res, {
        success: true,
        phases: MAVEN_PHASES,
        maven: mavenProjects(dir),
        gradle: gradleProjects(dir),
        cargo,
        go,
        cmake,
        dotnet,
        toolchains,
      });
    }
    case '/api/dev/endpoints': {
      const dir = ctx.trust(q.get('path'), 'inspect');
      const base = q.get('base') || '';
      const [spring, js, other, oas] = await Promise.all([
        springEndpoints(dir), jsEndpoints(dir), scanEndpoints(dir),
        base ? discoverOpenApi(base).catch(() => null) : Promise.resolve(null),
      ]);
      const staticList: Endpoint[] = [...spring.map((e: any) => ({ ...e, framework: 'Spring' })), ...js, ...other];
      return send(res, { success: true, endpoints: mergeEndpoints(staticList, oas?.endpoints ?? []), openapi: oas?.spec ?? null });
    }
    case '/api/dev/endpoints/targets': {
      const dir = ctx.trust(q.get('path'), 'inspect');
      return send(res, { success: true, targets: await detectBaseUrls(dir) });
    }
    case '/api/dev/spring/endpoints': {
      const dir = ctx.trust(q.get('path'), 'inspect');
      return send(res, { success: true, endpoints: await springEndpoints(dir) });
    }
    case '/api/dev/js/endpoints': {
      const dir = ctx.trust(q.get('path'), 'inspect');
      return send(res, { success: true, endpoints: await jsEndpoints(dir) });
    }
    case '/api/dev/http-test': {
      // HttpTestError carries its own status; the catch at the bottom of handleDevRequest turns it into the response.
      return send(res, await runHttpTest(await getBody()));
    }
    case '/api/dev/gutter/java': {
      const b = await getBody();
      const dir = ctx.trust(b.path, 'inspect');
      const file = ctx.trust(b.file, 'inspect');
      return send(res, { success: true, ...(await gutterInfo(dir, file, typeof b.code === 'string' ? b.code : undefined)) });
    }
    case '/api/dev/build/reload': {
      const b = await getBody();
      const ws = ctx.trust(b.workspace, 'reload');
      const file = ctx.trust(b.file, 'reload');
      const name = path.basename(file).toLowerCase();
      clearSpringCache();
      if (name === 'package.json') {
        const dir = path.dirname(file);
        const has = (f: string) => fs.existsSync(path.join(dir, f));
        const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
        return send(res, { success: true, run: { name: `${pm} install`, command: pm, args: ['install'], cwd: dir } });
      }
      if (/^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/.test(name)) {
        return send(res, { ...(await reloadBuildProject(ws, file)) });
      }
      return send(res, { success: false, error: 'Not a build file' }, 400);
    }
    default: return undefined;
  }
}

async function handlePythonAndTests(pathname: string, q: URLSearchParams, getBody: () => Promise<any>, res: http.ServerResponse, ctx: DevCtx): Promise<boolean | undefined> {
  switch (pathname) {
    case '/api/dev/python/interpreters': {
      const ws = ctx.trust(q.get('path'), 'inspect');
      return send(res, { success: true, ...(await listPythons(ws)) });
    }
    case '/api/dev/python/current': {
      const ws = ctx.trust(q.get('path'), 'inspect');
      const p = selectedPython(ws) || ctx.userPython() || (await detectPythonInterpreter(ws));
      const info = p ? await probePython(p, ws) : null;
      return send(res, { success: true, current: p && info ? { path: p, ...info } : null });
    }
    case '/api/dev/python/select': {
      const b = await getBody();
      const ws = ctx.trust(b.workspace, 'configure');
      const p = typeof b.path === 'string' ? b.path : '';
      if (p && !(await probePython(p, ws))) throw new Error('Not a working Python interpreter');
      saveSelectedPython(ws, p);
      // per-workspace choice lives in python-interpreters.json (read by detectPythonInterpreter); no global env
      restartLanguageServers(['python']);
      warmupWorkspace(ws);
      return send(res, { success: true });
    }
    case '/api/dev/test/discover':
      return send(res, { success: true, frameworks: discoverTests(ctx.trust(q.get('path'), 'inspect')) });
    case '/api/dev/test/run': {
      const b = await getBody();
      const dir = ctx.trust(b.dir, 'run tests in');
      const target = typeof b.target === 'string' && b.target ? ctx.trust(b.target, 'run tests in') : undefined;
      return send(res, { success: true, ...(await runTests(String(b.framework), dir, String(b.filter || ''), target)) });
    }
    case '/api/dev/test/stream': {
      const b = await getBody();
      const dir = ctx.trust(b.dir, 'run tests in');
      const target = typeof b.target === 'string' && b.target ? ctx.trust(b.target, 'run tests in') : undefined;
      await streamTests(String(b.framework), dir, String(b.filter || ''), target, res);
      return true;
    }
    case '/api/dev/test/resolve':
      return send(res, { success: true, ...resolveTestTarget(ctx.trust(q.get('path'), 'inspect')) });
    default: return undefined;
  }
}

async function handleDatabase(pathname: string, q: URLSearchParams, getBody: () => Promise<any>, res: http.ServerResponse, ctx: DevCtx): Promise<boolean | undefined> {
  switch (pathname) {
    case '/api/dev/db/detect': {
      const rawPath = q.get('path');
      let ws = '';
      if (rawPath) {
        try { ws = ctx.trust(rawPath, 'inspect'); } catch {}
      }
      return send(res, { success: true, connections: await detectConnections(ws) });
    }
    case '/api/dev/db/diagnose':
      return send(res, await diagnoseDb(q.get('path'), ctx));
    case '/api/dev/db/connect': {
      const b = await getBody();
      const id = String(b.id || '');
      const raw = String(b.target || '');
      if (id && raw) { connSecrets.set(id, raw); void refreshServerSettings(['sql']); }   // running SQL server learns the new connection
      return send(res, { success: true });
    }
    case '/api/dev/db/container-action': {
      const b = await getBody();
      const container = String(b.container || '').trim();
      const action = String(b.action || 'start').trim();
      await runContainerAction(container, action);
      return send(res, { success: true, action, container });
    }
    case '/api/dev/db/query': {
      const b = await getBody(); const t0 = Date.now();
      const engine = String(b.engine);
      const target = withDatabase(resolveDbTarget(b.id, b.target), engine, b.database);
      return send(res, { success: true, ...(await runDb(engine, target, b.sql, b.readOnly !== false, ctx)), ms: Date.now() - t0 });
    }
    case '/api/dev/db/transaction': {
      const b = await getBody(); const t0 = Date.now();
      const engine = String(b.engine);
      const target = withDatabase(resolveDbTarget(b.id, b.target), engine, b.database);
      return send(res, { success: true, ...(await runDbTransaction(engine, target, b.statements, ctx)), ms: Date.now() - t0 });
    }
    case '/api/dev/db/keys': {
      const b = await getBody(); const engine = String(b.engine);
      const table = String(b.table || '');
      if (!/^[\w$]+(\.[\w$]+)?$/.test(table)) throw new Error('Invalid table name');
      const target = withDatabase(resolveDbTarget(b.id, b.target), engine, b.database);
      const sql = keySql(engine, table);
      const [pk, fk] = await Promise.all([runDb(engine, target, sql.pk, true, ctx), runDb(engine, target, sql.fk, true, ctx)]);
      return send(res, {
        success: true,
        pk: pk.rows.map((r) => String(r[0])),
        fks: fk.rows.map((r) => ({ col: String(r[0]), refTable: String(r[1]), refCol: String(r[2]) })),
      });
    }
    case '/api/dev/db/schema': {
      const b = await getBody(); const engine = String(b.engine);
      const base = resolveDbTarget(b.id, b.target);
      const out = await introspect(engine, base, typeof b.database === 'string' ? b.database.trim() : '', connHints.get(String(b.id)) ?? [], ctx);
      return send(res, { success: true, ...out });
    }
    default: return undefined;
  }
}

async function handleFactsAndCrates(pathname: string, q: URLSearchParams, res: http.ServerResponse, ctx: DevCtx): Promise<boolean | undefined> {
  switch (pathname) {
    case '/api/dev/crates/latest': {
      const names = (q.get('names') || '').split(',').filter((n) => /^[A-Za-z0-9_-]{1,64}$/.test(n)).slice(0, 60);
      return send(res, { success: true, versions: await latestCrates([...new Set(names)]) });
    }
    case '/api/dev/xml-tags': {
      const ws = ctx.trust(q.get('path'), 'inspect');
      const kind = q.get('kind');
      const tags = kind === 'maven' ? await mavenTagNames(ws) : kind === 'html' ? htmlTagNamesFromTypes(ws) : [];
      return send(res, { success: true, tags });
    }
    case '/api/dev/python/builtins': {
      const ws = ctx.trust(q.get('path'), 'inspect');
      return send(res, { success: true, items: await pythonBuiltinsInfo(ws) });
    }
    case '/api/dev/facts': {
      const ws = ctx.trust(q.get('workspacePath'), 'inspect');
      const kind = q.get('kind');
      let value: unknown = null;
      if (kind === 'pyBuiltins') {
        // 27 = the client's marker for "decorator", 5 = class, 14 = constant, 1 = function (Monaco CompletionItemKind)
        value = (await pythonBuiltinsInfo(ws)).map((i: any) => ({
          name: i.name,
          kind: i.deco ? 27 : i.kind === 'class' ? 5 : i.kind === 'constant' ? 14 : 1,
          detail: i.sig ? `${i.name}${i.sig}` : i.name,
          doc: i.doc || '',
        }));
      } else if (kind === 'mavenTags') value = await mavenTagNames(ws);
      else if (kind === 'htmlTags') value = htmlTagNamesFromTypes(ws);
      else if (kind === 'jsxAttrs') value = jsxAttributeNames(ws);
      return send(res, { success: true, value });
    }
    case '/api/dev/packs/fetch':
      return send(res, { success: true, text: await fetchText(q.get('url') || '') });
    default: return undefined;
  }
}

export async function handleDevRequest(pathname: string, url: URL, getBody: () => Promise<any>, res: http.ServerResponse, ctx: DevCtx): Promise<boolean> {
  try {
    const q = url.searchParams;
    const r =
      (await handleBuildAndEndpoints(pathname, q, getBody, res, ctx)) ??
      (await handlePythonAndTests(pathname, q, getBody, res, ctx)) ??
      (await handleDatabase(pathname, q, getBody, res, ctx)) ??
      (await handleFactsAndCrates(pathname, q, res, ctx));
    if (r !== undefined) return r;
  } catch (e: any) {
    return send(res, { success: false, error: e?.message ?? String(e), needSecret: Boolean(e?.needSecret) }, e?.status || 500);
  }
  return false;
}
