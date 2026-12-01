import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { fetchText, stripJsonc, removeThemesBySource } from './themeManager';
import { handleHostRequest, stopHost, revokeTrust } from '../extHost/extHost';
import { isTrustedRequest } from '../security/originGuard';
import { OVSX, ID_RE, MAX_VSIX, inside, extDir, fetchLargeText, readRaw } from './common';
import { safeEntryPath, unzip } from './archive';
import { installFromVsixBuffer, installExtension, listInstalled, invalidateListCache, loadIconTheme } from './registry';
import { serveWebviewRequest, serveExtFileRequest } from './webview';

export { safeEntryPath, unzip, installFromVsixBuffer };

const searchCache = new Map<string, { t: number; data: any }>();
const searchInflight = new Map<string, Promise<any>>();

export async function handleExtRequest(pathname: string, url: URL, getBody: () => Promise<any>, res: http.ServerResponse, req?: http.IncomingMessage, ctx?: { trust: (p: unknown, what: string) => string }): Promise<boolean> {
  const send = (payload: object, status = 200): boolean => { res.writeHead(status); res.end(JSON.stringify(payload)); return true; };
  const q = url.searchParams;
  if (pathname.startsWith('/api/ext/host/')) return handleHostRequest(pathname, getBody, res, ctx);
  try {
    if (pathname.startsWith('/api/ext/webview/')) {
      return serveWebviewRequest(pathname, res, send);
    }

    switch (pathname) {
      case '/api/ext/search': {
        const text = q.get('q') || '';
        const offset = Math.max(0, Math.min(1000, Number(q.get('offset')) || 0));
        const category = q.get('category') || '';
        const cacheKey = `${text}:${offset}:${category}`;
        const cached = searchCache.get(cacheKey);
        if (cached && Date.now() - cached.t < 60_000) {
          return send({ success: true, ...cached.data });
        }
        let p = searchInflight.get(cacheKey);
        if (!p) {
          const params = new URLSearchParams({
            query: text, size: '30', offset: String(offset),
            sortBy: text ? 'relevance' : 'downloadCount', sortOrder: 'desc',
          });
          if (category) params.set('category', category);
          p = (async () => {
            const d = JSON.parse(await fetchText(`${OVSX}/-/search?${params}`));
            const extensions = (d.extensions || []).map((e: any) => ({
              id: `${e.namespace}.${e.name}`, namespace: e.namespace, name: e.name,
              displayName: e.displayName || e.name, description: e.description || '', version: e.version,
              downloads: e.downloadCount || 0, rating: e.averageRating, icon: e.files?.icon || '',
            }));
            const out = { total: d.totalSize || 0, extensions };
            if (searchCache.size > 100) searchCache.clear();
            searchCache.set(cacheKey, { t: Date.now(), data: out });
            return out;
          })().finally(() => searchInflight.delete(cacheKey));
          searchInflight.set(cacheKey, p);
        }
        return send({ success: true, ...(await p) });
      }
      case '/api/ext/detail': {
        const ns = q.get('ns') || '', name = q.get('name') || '';
        if (!ID_RE.test(ns) || !ID_RE.test(name)) return send({ success: false, error: 'Invalid id' }, 400);
        const m = JSON.parse(await fetchLargeText(`${OVSX}/${ns}/${name}`));
        let readme = '';
        try { if (m.files?.readme) readme = await fetchLargeText(m.files.readme); } catch {}
        let contributes: any = {};
        try {
          const pkg = JSON.parse(stripJsonc(await fetchLargeText(`${OVSX}/${ns}/${name}/${m.version}/file/package.json`)));
          const c = pkg.contributes || {};
          contributes = {
            themes: (c.themes || []).length, iconThemes: (c.iconThemes || []).length, snippets: (c.snippets || []).length,
            languages: (c.languages || []).length, grammars: (c.grammars || []).length, commands: (c.commands || []).length,
            keybindings: (c.keybindings || []).length, configuration: c.configuration ? 1 : 0, debuggers: (c.debuggers || []).length,
          };
        } catch {}
        return send({
          success: true,
          ext: {
            id: `${ns}.${name}`, namespace: ns, name, version: m.version, displayName: m.displayName || name,
            description: m.description || '', license: m.license || '', categories: m.categories || [], tags: (m.tags || []).slice(0, 12),
            downloads: m.downloadCount || 0, rating: m.averageRating, reviews: m.reviewCount || 0, timestamp: m.timestamp,
            repository: m.repository || '', homepage: m.homepage || '', icon: m.files?.icon || '',
            readme, readmeBase: `${OVSX}/${ns}/${name}/${m.version}/file/`, contributes,
          },
        });
      }
      case '/api/ext/install': {
        if (req && !isTrustedRequest(req)) return send({ success: false, error: 'Forbidden origin' }, 403);
        const b = await getBody();
        return send({ success: true, extension: await installExtension(String(b.namespace), String(b.name)) });
      }
      case '/api/ext/install-vsix': {
        if (req && !isTrustedRequest(req)) return send({ success: false, error: 'Forbidden origin' }, 403);
        let buf: Buffer;
        if (req && String(req.headers['content-type'] || '').startsWith('application/octet-stream')) {
          buf = await readRaw(req, MAX_VSIX);                       // browser drop / file picker: raw stream, no base64 overhead
        } else {
          const b = await getBody();                                // desktop: { filePath }
          const rawFp = typeof b.filePath === 'string' ? path.resolve(b.filePath) : '';
          if (!rawFp || !/\.vsix$/i.test(rawFp)) throw new Error('A .vsix file is required');
          const fp = ctx ? ctx.trust(rawFp, 'install VSIX') : rawFp;
          const st = await fs.promises.stat(fp);
          if (!st.isFile() || st.size > MAX_VSIX) throw new Error('Not a readable .vsix file under 300 MB');
          buf = await fs.promises.readFile(fp);
        }
        const extension = await installFromVsixBuffer(buf);
        return send({ success: true, extension, installed: extension.themes });
      }
      case '/api/ext/uninstall': {
        if (req && !isTrustedRequest(req)) return send({ success: false, error: 'Forbidden origin' }, 403);
        const b = await getBody();
        const id = `${b.namespace}.${b.name}`;
        if (!ID_RE.test(String(b.namespace)) || !ID_RE.test(String(b.name))) throw new Error('Invalid id');
        await stopHost(id);                                    // never delete the files of a running extension
        revokeTrust(id);
        removeThemesBySource(id);
        fs.rmSync(extDir(id), { recursive: true, force: true });
        fs.rmSync(path.join(os.homedir(), '.jetide', 'ext-secrets', `${id}.json`), { force: true });
        invalidateListCache();
        return send({ success: true });
      }
      case '/api/ext/list':
        return send({ success: true, extensions: listInstalled() });
      case '/api/ext/views': {
        const views = listInstalled().flatMap((e) => (e.views || []));
        return send({ success: true, views });
      }
      case '/api/ext/icon-themes': {
        const themes = listInstalled().flatMap((e) => (e.iconThemes || []).map((t: any) => ({ id: `${e.id}::${t.id}`, label: t.label, ext: e.displayName, version: e.version })));
        return send({ success: true, themes });
      }
      case '/api/ext/icon-theme': {
        const [extId, themeId] = String(q.get('id') || '').split('::');
        if (!ID_RE.test(extId || '') || !themeId) return send({ success: false, error: 'Invalid id' }, 400);
        return send({ success: true, theme: loadIconTheme(extId, themeId) });
      }
      case '/api/ext/snippets': {
        const out: Array<{ language: string; items: any[] }> = [];
        for (const e of listInstalled()) {
          for (const s of e.snippets || []) {
            try {
              const f = path.resolve(extDir(e.id), s.path);
              if (!inside(extDir(e.id), f) || fs.statSync(f).size > 2_000_000) continue;
              const raw = JSON.parse(stripJsonc(fs.readFileSync(f, 'utf8')));
              const items = Object.entries<any>(raw).map(([n, v]) => ({
                name: n, prefix: ([] as string[]).concat(v.prefix ?? []).map(String),
                body: ([] as string[]).concat(v.body ?? []).join('\n'), description: v.description || '',
              })).filter((i) => i.prefix.length && i.body);
              out.push({ language: s.language, items });
            } catch {}
          }
        }
        return send({ success: true, snippets: out });
      }
      case '/api/ext/file':
        return serveExtFileRequest(q, res, send);
    }
  } catch (e: any) {
    return send({ success: false, error: e?.message ?? String(e) }, 500);
  }
  return false;
}
