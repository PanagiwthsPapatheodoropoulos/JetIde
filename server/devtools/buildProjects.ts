import * as fs from 'fs';
import * as path from 'path';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { bin, exec, findFiles, wrapper } from './common';

// ============================ Build tools ============================
function pomInfo(raw: string) {
  const text = raw.replace(/<!--[\s\S]*?-->/g, '');
  const strip = (s: string, tag: string) => s.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g'), '');
  const head = ['parent', 'dependencyManagement', 'dependencies', 'build', 'profiles', 'reporting', 'pluginManagement', 'properties', 'repositories'].reduce(strip, text);
  const artifactId = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(head)?.[1] || '';
  const packaging = /<packaging>\s*([^<\s]+)/.exec(head)?.[1] || 'jar';
  const modules = [...text.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)].map((m) => m[1]);
  const depBlocks = strip(strip(text, 'dependencyManagement'), 'build').match(/<dependencies>[\s\S]*?<\/dependencies>/g) || [];
  const deps = (depBlocks.join('').match(/<dependency>[\s\S]*?<\/dependency>/g) || []).map((d) => {
    const g = (t: string) => new RegExp(`<${t}>\\s*([^<]*?)\\s*</${t}>`).exec(d)?.[1] || '';
    return { group: g('groupId'), artifact: g('artifactId'), version: g('version'), scope: g('scope') || 'compile' };
  });
  const plugins = [...new Set([...text.matchAll(/<plugin>[\s\S]*?<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g)].map((m) => m[1]))]
    .map((a) => ({ artifactId: a, prefix: a.replace(/^maven-(.+)-plugin$/, '$1').replace(/^(.+)-maven-plugin$/, '$1').replace(/-plugin$/, '') }));
  return { artifactId, packaging, modules, plugins, deps };
}

export function mavenProjects(root: string) {
  return findFiles(root, (n) => n === 'pom.xml', 3, 40).map((file) => {
    const dir = path.dirname(file);
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
    return { dir, rel: path.relative(root, dir).replace(/\\/g, '/') || '.', ...pomInfo(text), command: wrapper(dir, root, 'mvnw', 'mvnw.cmd', 'mvn') };
  });
}

export function gradleProjects(root: string) {
  return findFiles(root, (n) => n === 'build.gradle' || n === 'build.gradle.kts', 3, 40).map((file) => {
    const dir = path.dirname(file);
    let raw = ''; try { raw = fs.readFileSync(file, 'utf8'); } catch {}
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
    const plugins = new Set<string>();
    for (const m of code.matchAll(/\bid\s*\(?\s*["']([\w.\-]+)["']/g)) plugins.add(m[1]);
    for (const m of code.matchAll(/apply\s+plugin\s*:\s*["']([\w.\-]+)["']/g)) plugins.add(m[1]);
    for (const m of code.matchAll(/^\s*(java|application|java-library|war|groovy|scala|base)\s*$/gm)) plugins.add(m[1]);
    for (const m of code.matchAll(/\bkotlin\s*\(\s*["'](\w+)["']\s*\)/g)) plugins.add(`kotlin-${m[1]}`);
    for (const m of code.matchAll(/libs\.plugins\.android\.(application|library)/g)) plugins.add(`com.android.${m[1]}`);   // version-catalog aliases
    const deps = [...code.matchAll(/\b(implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|testCompileOnly|annotationProcessor|developmentOnly|kapt|ksp)\s*\(?\s*(?:platform\(\s*)?["']([^"':\s]+):([^"':\s]+)(?::([^"'\s]+))?["']/g)]
      .map((m) => ({ scope: m[1], group: m[2], artifact: m[3], version: m[4] || '' })).slice(0, 200);
    const modules: string[] = [];
    for (const s of ['settings.gradle', 'settings.gradle.kts']) {
      try {
        const st = fs.readFileSync(path.join(dir, s), 'utf8');
        for (const m of st.matchAll(/\binclude\s*\(?\s*((?:["'][^"']+["']\s*,?\s*)+)/g)) modules.push(...[...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]));
      } catch {}
    }
    const has = (re: RegExp) => [...plugins].some((p) => re.test(p));
    const tasks = ['clean', 'assemble', 'build', 'check', 'test'];
    if (has(/^application$/)) tasks.push('run', 'installDist');
    if (has(/springframework\.boot|spring-boot/)) tasks.push('bootRun', 'bootJar');
    if (has(/quarkus/)) tasks.push('quarkusDev', 'quarkusBuild');
    if (has(/^war$/)) tasks.push('war');
    if (has(/^com\.android\.application$/)) tasks.push('assembleDebug', 'installDebug', 'uninstallDebug', 'assembleRelease', 'bundleRelease', 'lint', 'connectedDebugAndroidTest');
    if (has(/^com\.android\.library$/)) tasks.push('assembleDebug', 'assembleRelease', 'lint');
    tasks.push('dependencies', 'tasks');
    for (const m of code.matchAll(/tasks\.(?:register|create)\s*(?:<[^>]+>)?\s*\(\s*["']([\w-]+)["']/g)) tasks.push(m[1]);
    for (const m of code.matchAll(/^\s*task\b\s*\(?\s*["']?([\w-]+)/gm)) tasks.push(m[1]);
    return {
      dir, rel: path.relative(root, dir).replace(/\\/g, '/') || '.', name: path.basename(dir),
      plugins: [...plugins].slice(0, 30), tasks: [...new Set(tasks)], deps, modules,
      command: wrapper(dir, root, 'gradlew', 'gradlew.bat', 'gradle'),
    };
  });
}

export async function cargoProjects(root: string) {
  const manifests = findFiles(root, (n) => n === 'Cargo.toml', 3, 20).map((f) => path.dirname(f));
  const roots = manifests.filter((d) => !manifests.some((o) => o !== d && d.startsWith(o + path.sep)));
  const out: any[] = [];
  for (const dir of roots.slice(0, 4)) {
    const r = await exec(await bin('cargo'), ['metadata', '--no-deps', '--format-version', '1'], dir, 60_000);
    if (!r.ok) { out.push({ dir, error: r.err.split('\n').filter(Boolean)[0] || 'cargo was not found on PATH' }); continue; }
    try {
      const j = JSON.parse(r.out);
      out.push({ dir, packages: (j.packages || []).map((p: any) => ({
        name: p.name, version: p.version, manifest: p.manifest_path,
        targets: (p.targets || []).map((t: any) => ({ name: t.name, kind: t.kind?.[0] || 'lib' })),
        deps: (p.dependencies || []).map((d: any) => ({ name: d.name, req: d.req, kind: d.kind || 'normal' })),
      })) });
    } catch { out.push({ dir, error: 'Could not parse cargo metadata' }); }
  }
  return out;
}

export async function goProjects(root: string) {
  const out: any[] = [];
  for (const file of findFiles(root, (n) => n === 'go.mod', 3, 8)) {
    const dir = path.dirname(file);
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
    const block = [...text.matchAll(/^require\s*\(([\s\S]*?)^\)/gm)].map((m) => m[1]).concat([...text.matchAll(/^require\s+(\S+\s+v\S+.*)$/gm)].map((m) => m[1])).join('\n');
    const requires: Array<{ path: string; version: string; indirect: boolean }> = [];
    for (const l of block.split(/\r?\n/)) { const m = /^\s*(\S+)\s+(v\S+)(\s*\/\/\s*indirect)?/.exec(l); if (m) requires.push({ path: m[1], version: m[2], indirect: !!m[3] }); }
    const r = await exec(await bin('go'), ['list', '-f', '{{.ImportPath}}\t{{.Name}}\t{{.Dir}}', './...'], dir, 30_000);
    const packages = r.ok ? r.out.split(/\r?\n/).filter(Boolean).map((l) => {
      const [importPath, name, d] = l.split('\t');
      return { importPath, name, rel: path.relative(dir, d || dir).replace(/\\/g, '/') || '.' };
    }) : [];
    out.push({
      dir, module: /^module\s+(\S+)/m.exec(text)?.[1] || path.basename(dir), goVersion: /^go\s+(\S+)/m.exec(text)?.[1] || '',
      requires, packages, error: r.ok ? undefined : (r.err.split('\n').filter(Boolean)[0] || 'go was not found on PATH'),
    });
  }
  return out;
}

export async function cmakeProjects(root: string) {
  const cando = findFiles(root, (n) => n.toLowerCase() === 'cmakelists.txt' || n.toLowerCase() === 'makefile', 3, 10);
  const out: any[] = [];
  for (const file of cando) {
    const dir = path.dirname(file);
    const isCMake = path.basename(file).toLowerCase() === 'cmakelists.txt';
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
    const projectName = isCMake ? (/project\s*\(\s*([A-Za-z0-9_.-]+)/i.exec(text)?.[1] || path.basename(dir)) : path.basename(dir);
    const targets: string[] = [];
    if (isCMake) {
      for (const m of text.matchAll(/add_(?:executable|library)\s*\(\s*([A-Za-z0-9_.-]+)/gi)) {
        targets.push(m[1]);
      }
    } else {
      for (const m of text.matchAll(/^([a-zA-Z0-9_.-]+)\s*:/gm)) {
        if (!['.PHONY', '.SUFFIXES', 'all', 'clean'].includes(m[1])) targets.push(m[1]);
      }
    }
    out.push({
      dir,
      type: isCMake ? 'cmake' : 'make',
      file: path.relative(dir, file),
      name: projectName,
      targets: targets.length ? targets : ['all'],
      hasBuildDir: fs.existsSync(path.join(dir, 'build')),
    });
  }
  return out;
}

export async function dotnetProjects(root: string) {
  const cando = findFiles(root, (n) => /\.(csproj|fsproj|sln)$/i.test(n), 3, 10);
  const out: any[] = [];
  for (const file of cando) {
    const dir = path.dirname(file);
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
    const tfm = /<TargetFramework>([^<]+)<\/TargetFramework>/i.exec(text)?.[1] || '';
    const isExe = /<OutputType>\s*Exe\s*<\/OutputType>/i.test(text);
    out.push({
      dir,
      file: path.relative(dir, file),
      name: path.basename(file, path.extname(file)),
      targetFramework: tfm,
      isExecutable: isExe,
    });
  }
  return out;
}

export async function detectToolchains(root: string) {
  const tools = [
    { id: 'cl', name: 'MSVC C/C++ Compiler (cl.exe)', category: 'compiler', binary: 'cl.exe', verArgs: ['/?'] },
    { id: 'clang', name: 'Clang C Compiler', category: 'compiler', binary: 'clang', verArgs: ['--version'] },
    { id: 'clang++', name: 'Clang++ C++ Compiler', category: 'compiler', binary: 'clang++', verArgs: ['--version'] },
    { id: 'gcc', name: 'GCC C Compiler', category: 'compiler', binary: 'gcc', verArgs: ['--version'] },
    { id: 'g++', name: 'G++ C++ Compiler', category: 'compiler', binary: 'g++', verArgs: ['--version'] },
    { id: 'link', name: 'MSVC Linker (link.exe)', category: 'linker', binary: 'link.exe', verArgs: ['/?'] },
    { id: 'lld', name: 'LLVM LLD Linker', category: 'linker', binary: 'lld', verArgs: ['--version'] },
    { id: 'ld', name: 'GNU LD Linker', category: 'linker', binary: 'ld', verArgs: ['--version'] },
    { id: 'cmake', name: 'CMake', category: 'build-tool', binary: 'cmake', verArgs: ['--version'] },
    { id: 'ninja', name: 'Ninja', category: 'build-tool', binary: 'ninja', verArgs: ['--version'] },
    { id: 'make', name: 'Make', category: 'build-tool', binary: 'make', verArgs: ['--version'] },
    { id: 'rustc', name: 'Rust Compiler (rustc)', category: 'compiler', binary: 'rustc', verArgs: ['--version'] },
    { id: 'cargo', name: 'Cargo', category: 'build-tool', binary: 'cargo', verArgs: ['--version'] },
    { id: 'go', name: 'Go Toolchain', category: 'compiler', binary: 'go', verArgs: ['version'] },
    { id: 'dotnet', name: '.NET CLI', category: 'build-tool', binary: 'dotnet', verArgs: ['--version'] },
    { id: 'adb', name: 'Android Debug Bridge (adb)', category: 'build-tool', binary: 'adb', verArgs: ['version'] },
    { id: 'flutter', name: 'Flutter SDK', category: 'build-tool', binary: 'flutter', verArgs: ['--version'] },
  ];

  const results: any[] = [];
  await Promise.all(
    tools.map(async (t) => {
      const p = await resolveOnPathAsync(t.binary);
      if (p) {
        let version = '';
        try {
          const r = await exec(p, t.verArgs, root, 4000);
          const first = (r.out || r.err || '').split('\n').filter(Boolean)[0] || '';
          version = first.replace(/^Microsoft \(R\)\s+/i, '').replace(/Copyright\s+.*$/i, '').trim();
        } catch {}
        results.push({ ...t, path: p, version, available: true });
      }
    })
  );
  return results;
}
