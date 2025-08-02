import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { searchWorkspaceFiles } from '../languageEngine/languageDefinitionEngine';
import {
  listJavaRuntimes,
  httpsGetBuffer,
  javaLspRequiredVersion,
} from '../lspBootstrap/lspBootstrap';
import type { LspSettings } from './types';
import { serverMap } from './state';
import { extraFor } from './registry';
import { findTsserverLibPath, tsserverOption } from './binaryResolution';

/** Equinox writes the real startup failure to <configuration>/<timestamp>.log and the workspace to .metadata/.log. */
export function readStartupLog(dirs: Array<string | undefined>): string {
  let out = '';
  for (const d of dirs) {
    if (!d) continue;
    try {
      const files = fs.readdirSync(d).filter((f) => f.endsWith('.log')).map((f) => path.join(d, f));
      files.push(path.join(d, '.metadata', '.log'));
      const newest = files.filter((f) => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (newest) out += '\n' + fs.readFileSync(newest, 'utf8').slice(-6000);
    } catch {}
  }
  return out;
}

export function classifyExit(_code: number | null, text: string): 'jdk' | 'lock' | 'bundles' | 'corrupt' {
  if (/UnsupportedClassVersionError|class file version|requires Java|Unsupported major\.minor/i.test(text)) return 'jdk';
  // OSGi drops bundles whose osgi.ee (Java version) isn't satisfied and then can't find the application
  if (/could not be found in the registry|org\.eclipse\.jdt\.ls\.core\.id1|Missing requirement.*osgi\.ee|osgi\.ee=JavaSE/i.test(text)) return 'bundles';
  if (/Could not acquire the workspace lock|workspace (?:is )?(?:already )?(?:in use|locked)|\.metadata[\\/]\.lock/i.test(text)) return 'lock';
  return 'corrupt';        // exit 13 without evidence of a lock: corrupt cache / bad agent / bad bundle
}

export function explainExit(code: number | null, tail: string, logText = ''): string {
  const text = `${tail}\n${logText}`;
  const kind = classifyExit(code, text);
  const need = javaLspRequiredVersion();
  if (kind === 'jdk') return `JDT.LS needs a newer JDK (${need || 21}+). Set JAVA_HOME or the JDK in Settings.`;
  if (kind === 'bundles') return `JDT.LS could not resolve its bundles${need ? ` (they require JDK ${need}+)` : ''}. Re-detecting the JDK and retrying with a clean cache.`;
  if (kind === 'lock') return 'Workspace locked by another JDT.LS process (retrying).';
  const lines = text.split('\n').map((l) => l.trim())
    .filter((l) => /(!MESSAGE|Exception|Error|Unresolved|Caused by|requirement)/.test(l) && !/^INFO/.test(l));
  const why = lines.slice(-2).join(' ') || tail.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
  return `Server exited (code ${code}). ${why}`.slice(0, 300);
}

/** Resolve a dotted settings section ("java.completion") out of a settings object. */
export function getSetting(settings: LspSettings | undefined, section: string): any {
  if (!settings) return undefined;
  if (!section) return settings;
  let node: any = settings;
  for (const part of section.split('.')) {
    if (node && typeof node === 'object' && part in node) node = node[part];
    else return undefined;
  }
  return node;
}

/** Read the project's declared Java version from Maven/Gradle build files. */
function detectProjectJavaVersion(root: string): number {
  for (const f of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
    try {
      const t = fs.readFileSync(path.join(root, f), 'utf8');
      const m = t.match(/<(?:maven\.compiler\.release|java\.version|maven\.compiler\.source|maven\.compiler\.target|release)>\s*(?:1\.)?(\d+)/)
        || t.match(/(?:sourceCompatibility|targetCompatibility|JavaVersion\.VERSION_|jvmToolchain\(|JavaLanguageVersion\.of\()\D*(?:1[._])?(\d+)/);
      if (m) return parseInt(m[1], 10);
    } catch {}
  }
  return 0;
}

async function projectImportsAwt(root: string): Promise<boolean> {
  try {
    return (await searchWorkspaceFiles(root, String.raw`^\s*import\s+(?:static\s+)?(?:java\.awt|javax\.swing)\.`, true, true, '*.java', 1)).length > 0;
  } catch { return false; }
}

/** ~/.jetide/jdtls-data|config/<hash> grew forever (one per workspace, one more per "locked" run). Drop what is untouched for N days. */
export function pruneStaleJdtlsData(maxAgeDays = 30): void {
  const base = path.join(os.homedir(), '.jetide');
  const live = new Set([...serverMap.values()].flatMap((s) => [s.dataDir, s.cfgDir].filter(Boolean) as string[]));
  for (const sub of ['jdtls-data', 'jdtls-config']) {
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(base, sub)); } catch { continue; }
    for (const n of names) {
      const dir = path.join(base, sub, n);
      if (live.has(dir)) continue;
      try {
        let newest = fs.statSync(dir).mtimeMs;
        try { newest = Math.max(newest, fs.statSync(path.join(dir, '.metadata')).mtimeMs); } catch {}   // .metadata/.lock is recreated on every start
        if (Date.now() - newest > maxAgeDays * 86_400_000) fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
}

/**
 * Build the JDT.LS settings object. Everything (JDK homes, default runtime) is
 * discovered dynamically - nothing is a fixed path. In particular the
 * `filteredTypes` list replaces the old "re-sort java.awt.* to the bottom" hack.
 */
export async function buildJavaSettings(root: string): Promise<LspSettings> {
  const runtimes = await listJavaRuntimes();            // newest first
  const target = detectProjectJavaVersion(root);
  // no declared version => NEWEST JDK (was the OLDEST one: `record`, `var`, text blocks become errors, `Record` gets suggested)
  const def = (target > 0 ? [...runtimes].reverse().find((r) => r.version >= target) : undefined) ?? runtimes[0];
  const usesAwt = await projectImportsAwt(root);
  return {
    java: {
      configuration: {
        updateBuildConfiguration: 'automatic',
        runtimes: (() => {
          const seen = new Set<string>();
          const list: Array<{ name: string; path: string; default: boolean }> = [];
          const eeName = (v: number) => (v <= 8 ? 'JavaSE-1.8' : `JavaSE-${v}`);
          const add = (v: number, home: string, isDefault: boolean) => {
            const name = eeName(v);
            if (seen.has(name)) return;
            seen.add(name);
            list.push({ name, path: home, default: isDefault });
          };
          const ordered = def ? [def, ...runtimes.filter((r) => r !== def)] : runtimes;
          for (const r of ordered) add(r.version, r.home, r === def);
          // The project asks for an execution environment (pom: release 17). If no installed JDK has exactly that
          // version the JRE container stays unresolved. Map every asked environment to the closest NEWER installed JDK.
          const newest = runtimes[0]?.version ?? 0;
          const asked = new Set<number>([8, 11, 17, 21, ...(target > 0 ? [target] : [])]);
          for (const v of [...asked].sort((a, b) => a - b)) {
            if (v > newest) continue;
            const host = [...runtimes].reverse().find((r) => r.version >= v);   // runtimes is newest-first
            if (host) add(v, host.home, false);
          }
          return list;
        })(),
      },
      completion: {
        enabled: true,
        guessMethodArguments: 'insertBestGuessedArguments',
        matchCase: 'firstLetter',      // like IntelliJ: typing `record` never offers / inserts `Record`
        maxResults: 200,
        // java.awt is only hidden when the project never imports AWT / Swing (it used to be hidden for everybody)
        filteredTypes: ['com.sun.*', 'sun.*', 'jdk.*', 'org.graalvm.*', 'io.micrometer.shaded.*', ...(usesAwt ? [] : ['java.awt.*'])],
      },
      import: {
        maven: { enabled: true },
        gradle: { enabled: true },
        generatesMetadataFilesAtProjectRoot: false,   // no .project / .classpath / .settings in your repo
        // **/.jetide/** matters: decompiled .java files are written there and must
        // not be indexed as project sources by JDT.LS.
        exclusions: ['**/node_modules/**', '**/.git/**', '**/.jetide/**', '**/target/**', '**/build/**'],
      },
      signatureHelp: { enabled: true, description: { enabled: true } },
      autobuild: { enabled: true },
      semanticTokens: { enabled: true },
      inlayHints: {
        parameterNames: { enabled: 'all' },
      },
      maven: { downloadSources: false },
      eclipse: { downloadSources: false },
    },
  };
}

/** Non-Java initializationOptions (ts/js/python/tailwind). */
let schemaStoreCache: Array<{ fileMatch: string[]; url: string }> | null = null;
async function loadSchemaStore(): Promise<Array<{ fileMatch: string[]; url: string }>> {
  if (schemaStoreCache) return schemaStoreCache;
  const file = path.join(os.homedir(), '.jetide', 'lsp', 'schemastore.json');
  try {
    if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 7 * 86_400_000) {
      return (schemaStoreCache = JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  } catch {}
  try {
    const url = 'https://www.schemastore.org/api/json/catalog.json';
    let r = await httpsGetBuffer(url, 8 * 1024 * 1024, 15000);
    if (r.status >= 300 && r.status < 400 && r.location) r = await httpsGetBuffer(new URL(r.location, url).href, 8 * 1024 * 1024, 15000);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const list = (JSON.parse(r.body.toString('utf8')).schemas || [])
      .filter((s: any) => s.url && Array.isArray(s.fileMatch) && s.fileMatch.length)
      .map((s: any) => ({ fileMatch: s.fileMatch, url: s.url }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(list));
    return (schemaStoreCache = list);
  } catch {
    try { return (schemaStoreCache = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return []; }
  }
}

export async function buildOtherInitOptions(
  language: string,
  workspacePath: string,
  cmd: { env?: Record<string, string> }
): Promise<LspSettings | null> {
  const lang = language.toLowerCase();
  const extra = extraFor(language);
  if (extra) return extra.initOptions ? extra.initOptions({ root: workspacePath, tsLib: findTsserverLibPath(workspacePath) }) : null;
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    return {
      hostInfo: 'jetide',
      maxTsServerMemory: 1536,                 // tsserver is the real memory hog, not the LSP wrapper
      tsserver: tsserverOption(workspacePath),
      preferences: {
        includeCompletionsForModuleExports: true,           // auto-import suggestions
        includeCompletionsForImportStatements: true,        // suggestions inside `import { | } from`
        includeCompletionsWithInsertText: true,
        includeCompletionsWithSnippetText: true,
        includeCompletionsWithClassMemberSnippets: true,
        includeCompletionsWithObjectLiteralMethodSnippets: true,
        includeAutomaticOptionalChainCompletions: true,
        allowIncompleteCompletions: true,
        importModuleSpecifierPreference: 'shortest',
        providePrefixAndSuffixTextForRename: true,
        includeInlayParameterNameHints: 'literals',
        includeInlayParameterNameHintsWhenArgumentMatchesName: false,
        includeInlayFunctionParameterTypeHints: false,
        includeInlayVariableTypeHints: false,
        includeInlayPropertyDeclarationTypeHints: false,
        includeInlayFunctionLikeReturnTypeHints: false,
        includeInlayEnumMemberValueHints: true,
      },
    };
  }
  if (lang === 'python') {
    // Pyright asks for "python" and "python.analysis" as separate sections; both are served from this object.
    return {
      python: {
        pythonPath: cmd.env?.JETIDE_PYTHON_PATH || undefined,
        analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true, diagnosticMode: 'openFilesOnly', typeCheckingMode: 'basic' },
      },
    };
  }
  if (lang === 'html') {
    return { provideFormatter: true, embeddedLanguages: { css: true, javascript: true }, configurationSection: ['html', 'css', 'javascript'] };
  }
  if (['css', 'scss', 'less'].includes(lang)) {
    const lint = { lint: { unknownAtRules: 'ignore' } };    // @tailwind / @apply / @layer are valid
    return { provideFormatter: true, css: lint, scss: lint, less: lint };
  }
  if (lang === 'json') {
    const schemas = await Promise.race([loadSchemaStore(), new Promise<never[]>((r) => setTimeout(() => r([]), 4000))]);
    return { provideFormatter: true, json: { validate: { enable: true }, schemas } };
  }
  if (lang === 'yaml') {
    return { yaml: { validate: true, completion: true, hover: true, format: { enable: true }, schemaStore: { enable: true, url: 'https://www.schemastore.org/api/json/catalog.json' } } };
  }
  if (['tailwindcss', 'tailwind'].includes(lang)) {
    return {
      tailwindCSS: {
        classAttributes: ['class', 'className', 'clsx', 'twMerge', 'cva', 'classes', 'classNames'],
        emmetCompletions: false,
      },
    };
  }
  return null;
}
