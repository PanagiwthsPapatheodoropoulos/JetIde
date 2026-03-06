import { csNs, slug, type ProjectTemplate } from './types';

export const javaMavenTemplate: ProjectTemplate = {
  id: 'java-maven',
  name: 'Java 21 Console Application (Maven)',
  language: 'java',
  category: 'Java',
  description: 'Standard Java project with Maven pom.xml and source directory layout.',
  icon: 'java',
  entryFile: 'src/main/java/com/example/Main.java',
  optionsSchema: [
    {
      id: 'javaVersion',
      label: 'Java SDK Version',
      type: 'select',
      default: '21',
      options: [
        { value: '21', label: 'Java 21 (LTS - Recommended)' },
        { value: '17', label: 'Java 17 (LTS)' },
        { value: '11', label: 'Java 11 (LTS)' },
        { value: '22', label: 'Java 22' },
        { value: '8', label: 'Java 8 (Legacy)' },
      ],
    },
    {
      id: 'groupId',
      label: 'Group ID',
      type: 'text',
      default: 'com.example',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)*$',
    },
    {
      id: 'artifactId',
      label: 'Artifact ID',
      type: 'text',
      default: '${projectName}',
    },
    {
      id: 'version',
      label: 'Version',
      type: 'text',
      default: '1.0-SNAPSHOT',
    },
    {
      id: 'includeJunit',
      label: 'Include JUnit 5 (Jupiter) Test Dependency',
      type: 'checkbox',
      default: true,
    },
  ],
  files: (projectName, options = {}) => {
    const javaVer = options.javaVersion || '21';
    const groupId = (options.groupId || 'com.example').trim();
    let artifactId = (options.artifactId || projectName).replace('${projectName}', projectName).trim();
    if (!artifactId) artifactId = slug(projectName);
    const ver = (options.version || '1.0-SNAPSHOT').trim();
    const junit = options.includeJunit !== false;

    const pkgPath = groupId.replace(/\./g, '/');
    const files: Record<string, string> = {
      'pom.xml': `<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <groupId>${groupId}</groupId>
    <artifactId>${artifactId}</artifactId>
    <version>${ver}</version>

    <properties>
        <maven.compiler.source>${javaVer}</maven.compiler.source>
        <maven.compiler.target>${javaVer}</maven.compiler.target>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>
${junit ? `
    <dependencies>
        <dependency>
            <groupId>org.junit.jupiter</groupId>
            <artifactId>junit-jupiter</artifactId>
            <version>5.10.2</version>
            <scope>test</scope>
        </dependency>
    </dependencies>
` : ''}${junit ? `
    <build>
        <plugins>
            <plugin>
                <artifactId>maven-surefire-plugin</artifactId>
                <version>3.2.5</version>
            </plugin>
        </plugins>
    </build>
` : ''}</project>
`,
      [`src/main/java/${pkgPath}/Main.java`]: `package ${groupId};

public class Main {
    public static void main(String[] args) {
        System.out.println("Hello from ${projectName} (Java ${javaVer})!");
    }
}
`,
      '.gitignore': `target/
*.class
.project
.classpath
.settings/
`,
    };

    if (junit) {
      files[`src/test/java/${pkgPath}/MainTest.java`] = `package ${groupId};

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertTrue;

public class MainTest {
    @Test
    void testApp() {
        assertTrue(true, "Main application test passed");
    }
}
`;
    }
    return files;
  },
};

export const DOTNET_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'dotnet-console',
    name: 'C# .NET Console Application',
    language: 'csharp',
    category: 'C# / .NET',
    description: 'Modern .NET console application using top-level statements and C# features.',
    icon: 'csharp',
    entryFile: 'Program.cs',
    optionsSchema: [
      {
        id: 'targetFramework',
        label: 'Target Framework (.NET)',
        type: 'select',
        default: 'net8.0',
        options: [
          { value: 'net9.0', label: '.NET 9.0 (Latest)' },
          { value: 'net8.0', label: '.NET 8.0 (LTS - Recommended)' },
          { value: 'net7.0', label: '.NET 7.0' },
          { value: 'net6.0', label: '.NET 6.0 (LTS)' },
        ],
      },
      {
        id: 'nullable',
        label: 'Nullable Reference Types',
        type: 'select',
        default: 'enable',
        options: [
          { value: 'enable', label: 'Enabled' },
          { value: 'disable', label: 'Disabled' },
        ],
      },
      {
        id: 'implicitUsings',
        label: 'Implicit Usings',
        type: 'select',
        default: 'enable',
        options: [
          { value: 'enable', label: 'Enabled' },
          { value: 'disable', label: 'Disabled' },
        ],
      },
    ],
    files: (projectName, options = {}) => {
      const tfm = options.targetFramework || 'net8.0';
      const nullable = options.nullable || 'enable';
      const usings = options.implicitUsings || 'enable';
      return {
        [`${projectName}.csproj`]: `<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>${tfm}</TargetFramework>
    <ImplicitUsings>${usings}</ImplicitUsings>
    <Nullable>${nullable}</Nullable>
  </PropertyGroup>

</Project>
`,
        'Program.cs': `// See https://aka.ms/new-console-template for more information
Console.WriteLine("Hello from ${projectName} (.NET ${tfm.replace('net', '')})!");
`,
        '.gitignore': `bin/
obj/
*.user
`,
      };
    },
  },
  {
    id: 'dotnet-webapi',
    name: 'C# ASP.NET Core Web API',
    language: 'csharp',
    category: 'C# / .NET',
    description: 'High-performance ASP.NET Core Web API with OpenAPI / Swagger.',
    icon: 'csharp',
    entryFile: 'Program.cs',
    optionsSchema: [
      {
        id: 'targetFramework',
        label: 'Target Framework (.NET)',
        type: 'select',
        default: 'net8.0',
        options: [
          { value: 'net9.0', label: '.NET 9.0 (Latest)' },
          { value: 'net8.0', label: '.NET 8.0 (LTS - Recommended)' },
          { value: 'net7.0', label: '.NET 7.0' },
        ],
      },
      {
        id: 'apiStyle',
        label: 'API Architecture',
        type: 'select',
        default: 'minimal',
        options: [
          { value: 'minimal', label: 'Minimal APIs (Lightweight & Modern)' },
          { value: 'controllers', label: 'Controllers (Classic MVC style)' },
        ],
      },
      {
        id: 'enableOpenApi',
        label: 'Enable OpenAPI / Swagger documentation',
        type: 'checkbox',
        default: true,
      },
      {
        id: 'nullable',
        label: 'Nullable Reference Types',
        type: 'select',
        default: 'enable',
        options: [
          { value: 'enable', label: 'Enabled' },
          { value: 'disable', label: 'Disabled' },
        ],
      },
    ],
    files: (projectName, options = {}) => {
      const tfm = options.targetFramework || 'net8.0';
      const style = options.apiStyle || 'minimal';
      const swagger = options.enableOpenApi !== false;
      const nullable = options.nullable || 'enable';

      const files: Record<string, string> = {
        [`${projectName}.csproj`]: `<Project Sdk="Microsoft.NET.Sdk.Web">

  <PropertyGroup>
    <TargetFramework>${tfm}</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>${nullable}</Nullable>
  </PropertyGroup>
${swagger ? `
  <ItemGroup>
    <PackageReference Include="Microsoft.AspNetCore.OpenApi" Version="${tfm === 'net9.0' ? '9.0.0' : '8.0.0'}" />
    <PackageReference Include="Swashbuckle.AspNetCore" Version="6.5.0" />
  </ItemGroup>
` : ''}</Project>
`,
        '.gitignore': `bin/\nobj/\n*.user\nappsettings.Development.json\n`,
        'appsettings.json': `{\n  "Logging": {\n    "LogLevel": {\n      "Default": "Information",\n      "Microsoft.AspNetCore": "Warning"\n    }\n  },\n  "AllowedHosts": "*"\n}\n`,
      };

      if (style === 'controllers') {
        files['Program.cs'] = `var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllers();
${swagger ? 'builder.Services.AddEndpointsApiExplorer();\nbuilder.Services.AddSwaggerGen();\n' : ''}
var app = builder.Build();

if (app.Environment.IsDevelopment())
{
${swagger ? '    app.UseSwagger();\n    app.UseSwaggerUI();\n' : ''}}

app.UseHttpsRedirection();
app.UseAuthorization();
app.MapControllers();

app.Run();
`;
        files['Controllers/HelloController.cs'] = `using Microsoft.AspNetCore.Mvc;

namespace ${csNs(projectName)}.Controllers;

[ApiController]
[Route("[controller]")]
public class HelloController : ControllerBase
{
    [HttpGet]
    public IActionResult Get()
    {
        return Ok(new { message = "Hello from ${projectName} Web API (.NET ${tfm})!" });
    }
}
`;
      } else {
        files['Program.cs'] = `var builder = WebApplication.CreateBuilder(args);
${swagger ? 'builder.Services.AddEndpointsApiExplorer();\nbuilder.Services.AddSwaggerGen();\n' : ''}
var app = builder.Build();

if (app.Environment.IsDevelopment())
{
${swagger ? '    app.UseSwagger();\n    app.UseSwaggerUI();\n' : ''}}

app.MapGet("/", () => new { message = "Hello from ${projectName} Minimal API (.NET ${tfm})!" });
app.MapGet("/health", () => Results.Ok(new { status = "healthy", timestamp = DateTime.UtcNow }));

app.Run();
`;
      }
      return files;
    },
  },
];

export const springInitializrTemplate: ProjectTemplate = {
  id: 'spring-initializr',
  name: 'Spring Boot (Spring Initializr)',
  language: 'java',
  category: 'Java',
  description: 'Generated live by start.spring.io: pick Boot version, build tool, Java version and starters.',
  icon: 'java',
  entryFile: '',
  remote: 'spring-initializr',
  files: () => ({}),
};
