import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { SAFE_PROJECT_NAME, sanitizeOptions, type ProjectTemplate } from './types';
import { SYSTEM_TEMPLATES } from './nativeAndSystems';
import { PYTHON_TEMPLATES } from './pythonTemplates';
import { reactViteTemplate, nodeExpressTemplate, nextJsTemplate } from './webTemplates';
import { javaMavenTemplate, DOTNET_TEMPLATES, springInitializrTemplate } from './jvmTemplates';
import { MOBILE_TEMPLATES } from './mobileTemplates';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../platform/spawnUtil';

const execFileAsync = promisify(execFile);

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  ...SYSTEM_TEMPLATES,
  ...PYTHON_TEMPLATES,
  reactViteTemplate,
  nodeExpressTemplate,
  javaMavenTemplate,
  ...DOTNET_TEMPLATES,
  nextJsTemplate,
  springInitializrTemplate,
  ...MOBILE_TEMPLATES,
];

export async function createProjectFromTemplate(params: {
  templateId: string;
  projectName: string;
  parentDir: string;
  initGit?: boolean;
  options?: Record<string, any>;
}): Promise<{ success: boolean; projectPath: string; entryFile?: string; error?: string; warning?: string }> {
  const { templateId, projectName, parentDir, initGit = true } = params;
  const tmpl = PROJECT_TEMPLATES.find((t) => t.id === templateId);
  if (!tmpl) return { success: false, projectPath: '', error: `Unknown template "${templateId}"` };
  if (tmpl.remote) return { success: false, projectPath: '', error: `"${tmpl.name}" is created through /api/project/${tmpl.remote === 'spring-initializr' ? 'spring/create' : tmpl.remote}.` };

  let options: Record<string, any>;
  try { options = sanitizeOptions(tmpl, params.options); }
  catch (e: any) { return { success: false, projectPath: '', error: e.message }; }

  const cleanName = String(projectName ?? '').trim();
  if (!SAFE_PROJECT_NAME.test(cleanName)) {
    return { success: false, projectPath: '', error: 'Invalid project name (letters, digits, "_", "-" and "." only).' };
  }
  const parent = path.resolve(parentDir);
  const targetDir = path.resolve(parent, cleanName);
  if (path.dirname(targetDir) !== parent) return { success: false, projectPath: '', error: 'Invalid project name.' };

  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
    return { success: false, projectPath: targetDir, error: `Directory "${targetDir}" already exists and is not empty.` };
  }

  const created = !fs.existsSync(targetDir);
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const generated = tmpl.files(cleanName, options);
    for (const [relPath, content] of Object.entries(generated)) {
      const fullPath = path.resolve(targetDir, relPath);
      const rel = path.relative(targetDir, fullPath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Template path escapes the project: ${relPath}`);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }

    const warnings: string[] = [];
    const runGitInit = async () => {
      if (!initGit) return;
      try { await execFileAsync('git', ['init', targetDir], { timeout: 20_000, windowsHide: true }); }
      catch (e: any) { warnings.push(`git init failed: ${e?.message || e}`); }
    };
    const runPost = async () => {
      // the name is handed to generators that must derive their own identifier (flutter create, react-native init)
      const post = tmpl.postInitCmd?.(targetDir, { ...options, __name: cleanName });
      if (!post) return;
      try {
        const bin = (await resolveOnPathAsync(post.cmd)) || post.cmd;          // .cmd / .bat shims (flutter.bat, npx.cmd) need resolveSpawn on Windows
        const sp = resolveSpawn(bin, post.args);
        await execFileAsync(sp.file, sp.args, {
          cwd: targetDir, timeout: tmpl.postInitTimeoutMs ?? 120_000, windowsHide: true,
          windowsVerbatimArguments: sp.verbatim, maxBuffer: 32 * 1024 * 1024,
        });
      } catch (e: any) { warnings.push(`${post.cmd} ${post.args.join(' ')} failed (${String(e?.message || e).split('\n')[0]}). Run it from the terminal.`); }
    };
    if (tmpl.postInitFirst) { await runPost(); await runGitInit(); }
    else { await runGitInit(); await runPost(); }

    const entryRel = tmpl.entryFile in generated ? tmpl.entryFile
      : Object.keys(generated).find((k) => path.posix.basename(k) === path.posix.basename(tmpl.entryFile))
      ?? (tmpl.entryFile && fs.existsSync(path.join(targetDir, tmpl.entryFile)) ? tmpl.entryFile : '');   // produced by the generator tool

    return {
      success: true,
      projectPath: targetDir,
      entryFile: entryRel ? path.join(targetDir, entryRel) : targetDir,
      warning: warnings.join(' ') || undefined,
    };
  } catch (err: any) {
    if (created) { try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch {} }
    return { success: false, projectPath: targetDir, error: err?.message || 'Failed to create project files.' };
  }
}
