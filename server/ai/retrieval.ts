import * as fs from 'fs';
import * as path from 'path';
import { searchWorkspaceFiles } from '../languageEngine/languageDefinitionEngine';
import { clip } from './budget';

export const SENSITIVE_FILE = /(^|[\\/])(\.env[^\\/]*|\.npmrc|\.netrc|\.pgpass|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|[^\\/]*\.(pem|key|p12|pfx|jks|keystore|kdbx)|[^\\/]*(secret|credential)s?[^\\/]*\.(json|ya?ml|properties|toml))$/i;
export const STOP = new Set(['this', 'that', 'with', 'from', 'what', 'where', 'which', 'would', 'could', 'should', 'there', 'their', 'about', 'please', 'file', 'code', 'make', 'need', 'want', 'have', 'does', 'into',
  'react', 'import', 'export', 'default', 'const', 'type', 'interface', 'string', 'number', 'void', 'class', 'function', 'return', 'static', 'public', 'private']);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface WorkspaceModule {
  name: string;
  rel: string;
  type: string;
  details: string;
}

const scanCache = new Map<string, { t: number; v: { modules: WorkspaceModule[]; summary: string } }>();

export function scanWorkspaceModules(ws: string): { modules: WorkspaceModule[]; summary: string } {
  const hit = scanCache.get(ws);
  if (hit && Date.now() - hit.t < 15_000) return hit.v;
  const modules: WorkspaceModule[] = [];
  const projectName = path.basename(ws);

  try {
    const entries = fs.readdirSync(ws, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory() && !ent.name.startsWith('.') && ent.name !== 'node_modules' && ent.name !== 'target' && ent.name !== 'dist' && ent.name !== 'build') {
        const sub = path.join(ws, ent.name);
        const rel = ent.name;

        // Java Maven
        if (fs.existsSync(path.join(sub, 'pom.xml'))) {
          let deps: string[] = [];
          try {
            const pomText = fs.readFileSync(path.join(sub, 'pom.xml'), 'utf8');
            deps = [...pomText.matchAll(/<artifactId>([^<]+)<\/artifactId>/g)].map(m => m[1]).filter(d => !d.includes('${')).slice(0, 10);
          } catch {}
          modules.push({
            name: ent.name,
            rel,
            type: 'Java Maven / Spring Boot',
            details: deps.length ? `pom.xml (deps: ${deps.join(', ')})` : 'pom.xml',
          });
        }
        // Java Gradle
        else if (fs.existsSync(path.join(sub, 'build.gradle')) || fs.existsSync(path.join(sub, 'build.gradle.kts'))) {
          modules.push({
            name: ent.name,
            rel,
            type: 'Java/Kotlin Gradle',
            details: 'build.gradle',
          });
        }
        // Python
        else if (fs.existsSync(path.join(sub, 'requirements.txt')) || fs.existsSync(path.join(sub, 'pyproject.toml'))) {
          let reqs = '';
          try {
            const reqFile = path.join(sub, 'requirements.txt');
            if (fs.existsSync(reqFile)) {
              reqs = fs.readFileSync(reqFile, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).slice(0, 10).join(', ');
            }
          } catch {}
          modules.push({
            name: ent.name,
            rel,
            type: 'Python Service',
            details: reqs ? `requirements.txt (${reqs})` : 'Python',
          });
        }
        // Node / Web
        else if (fs.existsSync(path.join(sub, 'package.json'))) {
          let deps = '';
          try {
            const pkg = JSON.parse(fs.readFileSync(path.join(sub, 'package.json'), 'utf8'));
            deps = Object.keys({ ...pkg.dependencies }).slice(0, 8).join(', ');
          } catch {}
          modules.push({
            name: ent.name,
            rel,
            type: 'Node / Web',
            details: deps ? `package.json (${deps})` : 'Node.js',
          });
        }
        // General subfolder with code
        else {
          modules.push({
            name: ent.name,
            rel,
            type: 'Subfolder',
            details: 'Directory',
          });
        }
      }
    }
  } catch {}

  // Check root config files
  const rootConfigs: string[] = [];
  if (fs.existsSync(path.join(ws, 'docker-compose.yml'))) rootConfigs.push('docker-compose.yml');
  if (fs.existsSync(path.join(ws, 'pom.xml'))) rootConfigs.push('pom.xml (root)');
  if (fs.existsSync(path.join(ws, 'package.json'))) rootConfigs.push('package.json (root)');
  if (fs.existsSync(path.join(ws, 'requirements.txt'))) rootConfigs.push('requirements.txt (root)');

  let summary = `Project Root: ${projectName} (${ws})\n`;
  if (rootConfigs.length) summary += `Root Configs: ${rootConfigs.join(', ')}\n`;
  summary += `Project Subfolders & Modules (All Captured & Searchable):\n`;
  for (const m of modules) {
    summary += `- ${m.rel}/: [${m.type}] ${m.details}\n`;
  }

  const out = { modules, summary };
  if (scanCache.size > 20) scanCache.clear();
  scanCache.set(ws, { t: Date.now(), v: out });
  return out;
}

/** Smart dynamic retrieval: searches across the ENTIRE opened project and all its subfolders */
export async function retrieve(
  ws: string,
  question: string,
  activeFilePath?: string,
  activeFileContent?: string,
  maxChars = 24_000
): Promise<{ text: string; blocks: string[]; files: string[] }> {
  const candidates = new Set<string>();
  const retrievedFiles: string[] = [];
  const parts: string[] = [];
  let used = 0;
  const room = () => maxChars - used;

  // 1. Identifiers from question
  for (const w of question.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) ?? []) {
    if (!STOP.has(w.toLowerCase())) candidates.add(w);
  }

  // 2. If active file is a test/coverage file, find the implementation class under test
  if (activeFilePath) {
    const baseName = path.basename(activeFilePath).replace(/\.[^.]+$/, '');
    const testTarget = baseName.replace(/(Test|Tests|Coverage|Spec|IT)$/, '');
    if (testTarget && testTarget !== baseName && testTarget.length >= 3) {
      candidates.add(testTarget);
      try {
        const found = await searchWorkspaceFiles(ws, `(?:class|interface|enum|record)\\s+${testTarget}\\b`, false, true, undefined, 5);
        for (const f of found) {
          if (!f.filePath.endsWith('.class') && !f.filePath.includes('/target/') && !f.filePath.includes('\\target\\')) {
            const rel = path.relative(ws, f.filePath).replace(/\\/g, '/');
            if (!retrievedFiles.includes(rel)) {
              if (fs.statSync(f.filePath).size > 400_000) continue;
              const txt = clip(fs.readFileSync(f.filePath, 'utf8'), Math.min(room(), 12_000));
              used += txt.length;
              retrievedFiles.push(rel);
              parts.push(`### Target Implementation: ${rel}\n\`\`\`\n${txt}\n\`\`\``);
              break;
            }
          }
        }
      } catch {}
    }
  }

  // 3. Extract imported types and declared classes
  if (activeFileContent) {
    const imports = activeFileContent.match(/import\s+(?:static\s+)?([A-Za-z0-9_.]+)/g) || [];
    for (const imp of imports.slice(0, 15)) {
      const segs = imp.split('.');
      const last = segs[segs.length - 1];
      if (last && last.length >= 3 && !STOP.has(last.toLowerCase())) candidates.add(last);
    }
    for (const m of activeFileContent.matchAll(/from\s+['"]\.{1,2}\/([^'"]+)['"]/g)) {
      const base = path.basename(m[1]).replace(/\.[^.]+$/, '');
      if (base.length >= 3 && !STOP.has(base.toLowerCase())) candidates.add(base);
    }
    for (const m of activeFileContent.matchAll(/\b(?:class|interface|enum|record)\s+([A-Za-z0-9_]+)/g)) {
      if (m[1] && m[1].length >= 3) candidates.add(m[1]);
    }
  }

  const words = [...candidates].slice(0, 15);
  if (words.length) {
    // Search across the WHOLE opened project (all subfolders)
    const hits = await searchWorkspaceFiles(ws, `\\b(?:${words.map(esc).join('|')})\\b`, false, true, undefined, 800);

    const by = new Map<string, { n: number; lines: number[]; score: number }>();

    for (const h of hits) {
      if (/([\\/](target|build|dist|\.idea|\.git|node_modules|__pycache__|\.ruff_cache)[\\/])/i.test(h.filePath)) continue;
      if (SENSITIVE_FILE.test(h.filePath)) continue;
      if (activeFilePath && path.resolve(h.filePath) === path.resolve(activeFilePath)) continue;
      const rel = path.relative(ws, h.filePath).replace(/\\/g, '/');
      if (retrievedFiles.includes(rel)) continue;

      const e = by.get(h.filePath) ?? { n: 0, lines: [], score: 0 };
      e.n++;
      if (e.lines.length < 5) e.lines.push(h.line);
      e.score += 1.0;
      by.set(h.filePath, e);
    }

    for (const [file, e] of [...by.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 6)) {
      if (room() < 1500) break;
      let text = '';
      try {
        if (fs.statSync(file).size > 400_000) continue;
        text = fs.readFileSync(file, 'utf8');
      } catch { continue; }
      const rel = path.relative(ws, file).replace(/\\/g, '/');
      const budget = Math.min(room(), 24_000);
      let block: string;
      if (text.length <= budget) {
        block = `### Relevant Project File: ${rel} (Full File)\n\`\`\`\n${text}\n\`\`\``;
      } else {
        const lines = text.split('\n');
        const from = Math.max(0, Math.min(...e.lines) - 25);
        const to = Math.min(lines.length, Math.max(...e.lines) + 45);
        const snip = clip(lines.slice(from, to).join('\n'), budget);
        block = `### Relevant Project Code: ${rel} (lines ${from + 1}-${to} of ${lines.length})\n\`\`\`\n${snip}\n\`\`\``;
      }
      used += block.length;
      retrievedFiles.push(rel);
      parts.push(block);
    }
  }

  return { text: parts.join('\n\n'), blocks: parts, files: retrievedFiles };
}

export const SYSTEM = `You are the AI coding assistant built directly into JetIDE.
You have direct dynamic awareness of the entire opened project and ALL its subfolders, modules, framework conventions, open editor tabs, and compiler diagnostics.
Be direct, concise, and provide complete, working code solutions.

CRITICAL WORKFLOW & REASONING RULES:
1. THINK FIRST: Start your response with a concise thinking step inside <think>...</think> tags (approx. 80-200 words).
   In your thinking:
   - Identify which files and modules across the opened project (and its subfolders) are involved.
   - Cross-reference the exact code, classes, methods, and configurations provided in Context.
   - Outline the verified plan without guessing.
   Do not make thinking an absurd length; keep it focused, analytical, and grounded (80-200 words).
2. NO SPECULATION: Ground all solutions, method names, type signatures, and imports STRICTLY on the real code provided in Context.
   DO NOT invent or speculate methods, constructor parameters, entity fields, or endpoints that are not in the Context.
3. OUTPUT FORMAT: After </think>, output your final answer. When proposing file changes or new files, output the COMPLETE content in ONE code block:
\`\`\`<language> file="<path relative to workspace root>"
...
\`\`\`
Never output placeholders like '// rest of code stays the same' or truncated files. JetIDE provides a one-click 'Review & Apply' button that computes a visual diff directly from this format.`;
