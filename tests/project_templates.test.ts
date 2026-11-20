import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PROJECT_TEMPLATES, createProjectFromTemplate } from '../server/projects/projectTemplates';
import { detectBootVersion } from '../server/projects/springInitializr';

describe('Project Templates and Options', () => {
  const tmpDirs: string[] = [];

  const makeTmp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jetide-tmpl-test-'));
    tmpDirs.push(d);
    return d;
  };

  afterEach(() => {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
    tmpDirs.length = 0;
  });

  it('all templates define valid metadata and optionsSchema', () => {
    expect(PROJECT_TEMPLATES.length).toBeGreaterThanOrEqual(16);
    for (const t of PROJECT_TEMPLATES) {
      expect(t.id).toBeTruthy();
      expect(t.name).toBeTruthy();
      expect(t.language).toBeTruthy();
      expect(t.category).toBeTruthy();
      if (!t.remote) {
        expect(typeof t.files).toBe('function');
        if (t.optionsSchema) {
          for (const opt of t.optionsSchema) {
            expect(opt.id).toBeTruthy();
            expect(opt.label).toBeTruthy();
            expect(['select', 'text', 'checkbox']).toContain(opt.type);
            expect(opt.default !== undefined).toBe(true);
            if (opt.type === 'select') {
              expect(Array.isArray(opt.options)).toBe(true);
              expect(opt.options!.length).toBeGreaterThan(0);
              expect(opt.options!.some((o) => o.value === opt.default)).toBe(true);
            }
          }
        }
      }
    }
  });

  it('creates C++ modern project with C++23 and CTest enabled', async () => {
    const parent = makeTmp();
    const res = await createProjectFromTemplate({
      templateId: 'cpp-cmake',
      projectName: 'test_cpp_proj',
      parentDir: parent,
      initGit: false,
      options: { standard: '23', includeTests: true },
    });
    expect(res.success).toBe(true);
    const cmake = fs.readFileSync(path.join(res.projectPath, 'CMakeLists.txt'), 'utf8');
    expect(cmake).toContain('set(CMAKE_CXX_STANDARD 23)');
    expect(cmake).toContain('enable_testing()');
    expect(fs.existsSync(path.join(res.projectPath, 'tests', 'test_main.cpp'))).toBe(true);
  });

  it('creates C# ASP.NET Core Web API with .NET 9.0 and controllers', async () => {
    const parent = makeTmp();
    const res = await createProjectFromTemplate({
      templateId: 'dotnet-webapi',
      projectName: 'WebApi9',
      parentDir: parent,
      initGit: false,
      options: { targetFramework: 'net9.0', apiStyle: 'controllers', enableOpenApi: true },
    });
    expect(res.success).toBe(true);
    const csproj = fs.readFileSync(path.join(res.projectPath, 'WebApi9.csproj'), 'utf8');
    expect(csproj).toContain('<TargetFramework>net9.0</TargetFramework>');
    expect(csproj).toContain('Swashbuckle.AspNetCore');
    const program = fs.readFileSync(path.join(res.projectPath, 'Program.cs'), 'utf8');
    expect(program).toContain('builder.Services.AddControllers()');
    expect(fs.existsSync(path.join(res.projectPath, 'Controllers', 'HelloController.cs'))).toBe(true);
  });

  it('creates C# .NET Console application with .NET 8.0 and nullable', async () => {
    const parent = makeTmp();
    const res = await createProjectFromTemplate({
      templateId: 'dotnet-console',
      projectName: 'ConsoleApp',
      parentDir: parent,
      initGit: false,
      options: { targetFramework: 'net8.0', nullable: 'enable' },
    });
    expect(res.success).toBe(true);
    const csproj = fs.readFileSync(path.join(res.projectPath, 'ConsoleApp.csproj'), 'utf8');
    expect(csproj).toContain('<TargetFramework>net8.0</TargetFramework>');
    expect(csproj).toContain('<Nullable>enable</Nullable>');
  });

  it('creates Java Maven application with Java 21, JUnit 5, and custom coordinates', async () => {
    const parent = makeTmp();
    const res = await createProjectFromTemplate({
      templateId: 'java-maven',
      projectName: 'InventoryService',
      parentDir: parent,
      initGit: false,
      options: { javaVersion: '21', groupId: 'org.acme.corp', artifactId: 'inventory', includeJunit: true },
    });
    expect(res.success).toBe(true);
    const pom = fs.readFileSync(path.join(res.projectPath, 'pom.xml'), 'utf8');
    expect(pom).toContain('<maven.compiler.source>21</maven.compiler.source>');
    expect(pom).toContain('<groupId>org.acme.corp</groupId>');
    expect(pom).toContain('<artifactId>inventory</artifactId>');
    expect(pom).toContain('junit-jupiter');
    expect(fs.existsSync(path.join(res.projectPath, 'src/main/java/org/acme/corp/Main.java'))).toBe(true);
    expect(fs.existsSync(path.join(res.projectPath, 'src/test/java/org/acme/corp/MainTest.java'))).toBe(true);
  });

  it('creates Python FastAPI project with custom port and Pydantic V2', async () => {
    const parent = makeTmp();
    const res = await createProjectFromTemplate({
      templateId: 'python-fastapi',
      projectName: 'fastapi_sample',
      parentDir: parent,
      initGit: false,
      options: { pythonVersion: '3.12', port: '9000', includePydantic: true },
    });
    expect(res.success).toBe(true);
    const mainPy = fs.readFileSync(path.join(res.projectPath, 'main.py'), 'utf8');
    expect(mainPy).toContain('class Item(BaseModel):');
    expect(mainPy).toContain('port=9000');
  });

  it('creates Next.js project with App Router and Tailwind CSS', async () => {
    const parent = makeTmp();
    const res = await createProjectFromTemplate({
      templateId: 'ts-next',
      projectName: 'my_next_site',
      parentDir: parent,
      initGit: false,
      options: { router: 'app', tailwind: true },
    });
    expect(res.success).toBe(true);
    expect(fs.existsSync(path.join(res.projectPath, 'app', 'layout.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(res.projectPath, 'app', 'page.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(res.projectPath, 'tailwind.config.js'))).toBe(true);
  });

  it('detects Spring Boot versions correctly without legacy RELEASE suffixes', () => {
    const pom = `
    <parent>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-starter-parent</artifactId>
        <version>4.1.2.RELEASE</version>
    </parent>`;
    expect(detectBootVersion('pom.xml', pom)).toBe('4.1.2');

    const gradle = `plugins { id 'org.springframework.boot' version '3.2.5' }`;
    expect(detectBootVersion('build.gradle', gradle)).toBe('3.2.5');
  });

  it('rejects option values that would inject code', async () => {
    const res = await createProjectFromTemplate({
      templateId: 'rust-axum', projectName: 'inj', parentDir: makeTmp(), initGit: false,
      options: { port: '3000"; std::process::exit(1); //' },
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Invalid value/);
  });

  it('survives options: null and opens a real entry file for custom Java groupIds', async () => {
    const parent = makeTmp();
    expect((await createProjectFromTemplate({ templateId: 'c-cmake', projectName: 'c1', parentDir: parent, initGit: false, options: null as any })).success).toBe(true);
    const res = await createProjectFromTemplate({ templateId: 'java-maven', projectName: 'j1', parentDir: parent, initGit: false, options: { groupId: 'org.acme.corp' } });
    expect(res.success).toBe(true);
    expect(fs.existsSync(res.entryFile!)).toBe(true);
  });

  it('generates a valid C# namespace for names like my-app', async () => {
    const res = await createProjectFromTemplate({ templateId: 'dotnet-webapi', projectName: 'my-app', parentDir: makeTmp(), initGit: false, options: { apiStyle: 'controllers' } });
    expect(fs.readFileSync(path.join(res.projectPath, 'Controllers', 'HelloController.cs'), 'utf8')).toContain('namespace my_app.Controllers;');
  });
});
