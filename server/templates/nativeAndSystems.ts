import { crateName, slug, type ProjectTemplate } from './types';

export const SYSTEM_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'cpp-cmake',
    name: 'C++ Modern Application (CMake)',
    language: 'cpp',
    category: 'C / C++',
    description: 'Modern C++ project configured with CMake, header hierarchy, and compiler warning flags.',
    icon: 'cpp',
    entryFile: 'src/main.cpp',
    optionsSchema: [
      {
        id: 'standard',
        label: 'C++ Standard',
        type: 'select',
        default: '20',
        options: [
          { value: '23', label: 'C++23 (Modern / Latest)' },
          { value: '20', label: 'C++20 (Recommended Default)' },
          { value: '17', label: 'C++17' },
          { value: '14', label: 'C++14' },
        ],
      },
      {
        id: 'buildType',
        label: 'Default Build Type',
        type: 'select',
        default: 'Debug',
        options: [
          { value: 'Debug', label: 'Debug (-g, unoptimized)' },
          { value: 'Release', label: 'Release (-O3, NDEBUG)' },
          { value: 'RelWithDebInfo', label: 'RelWithDebInfo (-O2 -g)' },
        ],
      },
      {
        id: 'includeTests',
        label: 'Enable CTest test framework & sample test',
        type: 'checkbox',
        default: false,
      },
    ],
    files: (projectName, options = {}) => {
      const std = options.standard || '20';
      const tests = !!options.includeTests;
      const buildType = options.buildType || 'Debug';
      const res: Record<string, string> = {
        'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)
project(${projectName} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD ${std})
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE ${buildType} CACHE STRING "Build type" FORCE)
endif()

add_executable(${projectName}
    src/main.cpp
)

target_include_directories(${projectName} PRIVATE
    include
)

if (MSVC)
    target_compile_options(${projectName} PRIVATE /W4 /permissive- /utf-8)
else()
    target_compile_options(${projectName} PRIVATE -Wall -Wextra)
endif()
${tests ? `\nenable_testing()\nadd_executable(${projectName}_test tests/test_main.cpp)\ntarget_include_directories(${projectName}_test PRIVATE include)\nadd_test(NAME ${projectName}_test COMMAND ${projectName}_test)\n` : ''}`,
        'src/main.cpp': `#include <iostream>
#include <string>
#include "common.h"

int main() {
    std::cout << getGreeting("${projectName}") << std::endl;
    return 0;
}
`,
        'include/common.h': `#pragma once

#include <string>

inline std::string getGreeting(const std::string& name) {
    return "Hello from " + name + " (C++" + std::to_string(${std}) + ")!";
}
`,
        '.gitignore': `build/
bin/
out/
.vs/
*.obj
*.exe
*.pdb
*.ilk
compile_commands.json
`,
        'README.md': `# ${projectName}

Modern C++${std} Project built with CMake.

## Build & Run

\`\`\`bash
cmake -B build
cmake --build build
./build/${projectName}
\`\`\`
`,
      };
      if (tests) {
        res['tests/test_main.cpp'] = `#include <cassert>
#include <iostream>
#include "common.h"

int main() {
    assert(!getGreeting("Test").empty());
    std::cout << "All C++${std} tests passed!" << std::endl;
    return 0;
}
`;
      }
      return res;
    },
  },
  {
    id: 'cpp-sdl2',
    name: 'C++ Game / Graphics (SDL2 & OpenGL)',
    language: 'cpp',
    category: 'C / C++',
    description: '2D/3D Game & Graphics starter with SDL2 windowing and modern OpenGL loop.',
    icon: 'cpp',
    entryFile: 'src/main.cpp',
    optionsSchema: [
      {
        id: 'standard',
        label: 'C++ Standard',
        type: 'select',
        default: '20',
        options: [
          { value: '20', label: 'C++20 (Recommended)' },
          { value: '17', label: 'C++17' },
          { value: '23', label: 'C++23' },
        ],
      },
      {
        id: 'windowWidth',
        label: 'Window Width (px)',
        type: 'text',
        default: '800',
        pattern: '^\\d{1,5}$',
      },
      {
        id: 'windowHeight',
        label: 'Window Height (px)',
        type: 'text',
        default: '600',
        pattern: '^\\d{1,5}$',
      },
    ],
    files: (projectName, options = {}) => {
      const std = options.standard || '20';
      const w = parseInt(options.windowWidth, 10) || 800;
      const h = parseInt(options.windowHeight, 10) || 600;
      return {
        'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)
project(${projectName} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD ${std})
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(SDL2 REQUIRED)
find_package(OpenGL REQUIRED)

add_executable(${projectName}
    src/main.cpp
)

target_link_libraries(${projectName} PRIVATE
    SDL2::SDL2
    OpenGL::GL
)

target_include_directories(${projectName} PRIVATE
    include
)
`,
        'src/main.cpp': `#include <iostream>

constexpr int WINDOW_WIDTH = ${w};
constexpr int WINDOW_HEIGHT = ${h};

int main(int argc, char* argv[]) {
    std::cout << "${projectName}: SDL2 / OpenGL starter ready (" << WINDOW_WIDTH << "x" << WINDOW_HEIGHT << ", C++${std})." << std::endl;
    return 0;
}
`,
        '.gitignore': `build/
bin/
.vs/
*.exe
*.pdb
`,
      };
    },
  },
  {
    id: 'c-cmake',
    name: 'C Application (C17 / C23 CMake)',
    language: 'c',
    category: 'C / C++',
    description: 'Standard C application with CMake, header files, and compiler warnings enabled.',
    icon: 'c',
    entryFile: 'src/main.c',
    optionsSchema: [
      {
        id: 'standard',
        label: 'C Standard',
        type: 'select',
        default: '17',
        options: [
          { value: '23', label: 'C23 (Modern ISO C)' },
          { value: '17', label: 'C17 (Recommended Default)' },
          { value: '11', label: 'C11' },
          { value: '99', label: 'C99' },
        ],
      },
      {
        id: 'includeMath',
        label: 'Link C Math Library (-lm on Unix)',
        type: 'checkbox',
        default: true,
      },
    ],
    files: (projectName, options = {}) => {
      const std = options.standard || '17';
      const linkMath = options.includeMath !== false;
      return {
        'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)
project(${projectName} LANGUAGES C)

set(CMAKE_C_STANDARD ${std})
set(CMAKE_C_STANDARD_REQUIRED ON)

add_executable(${projectName}
    src/main.c
)
${linkMath ? `\nif (NOT MSVC)\n    target_link_libraries(${projectName} PRIVATE m)\nendif()\n` : ''}`,
        'src/main.c': `#include <stdio.h>

int main(int argc, char* argv[]) {
    printf("Hello from %s (C%s)!\\n", "${projectName}", "${std}");
    return 0;
}
`,
        '.gitignore': `build/
bin/
*.exe
*.obj
`,
      };
    },
  },
  {
    id: 'rust-bin',
    name: 'Rust Application (Cargo)',
    language: 'rust',
    category: 'Rust',
    description: 'Idiomatic Rust binary project managed with Cargo.',
    icon: 'rust',
    entryFile: 'src/main.rs',
    optionsSchema: [
      {
        id: 'edition',
        label: 'Rust Edition',
        type: 'select',
        default: '2021',
        options: [
          { value: '2021', label: '2021 Edition (Stable / Recommended)' },
          { value: '2024', label: '2024 Edition' },
          { value: '2018', label: '2018 Edition' },
        ],
      },
      {
        id: 'includeClap',
        label: 'Include Clap CLI Argument Parser',
        type: 'checkbox',
        default: true,
      },
    ],
    files: (projectName, options = {}) => {
      const edition = options.edition || '2021';
      const withClap = options.includeClap !== false;
      const pkg = crateName(projectName);
      return {
        'Cargo.toml': `[package]
name = "${pkg}"
version = "0.1.0"
edition = "${edition}"

[dependencies]
${withClap ? 'clap = { version = "4", features = ["derive"] }\n' : ''}`,
        'src/main.rs': withClap
          ? `use clap::Parser;

#[derive(Parser, Debug)]
#[command(version, about = "Created with JetIDE")]
struct Args {
    #[arg(short, long, default_value = "World")]
    name: String,
}

fn main() {
    let args = Args::parse();
    println!("Hello, {} from {} (Rust {})!", args.name, "${projectName}", "${edition}");
}
`
          : `fn main() {
    println!("Hello from {} (Rust {})!", "${projectName}", "${edition}");
}
`,
        '.gitignore': `target/
**/*.rs.bk
`,
      };
    },
  },
  {
    id: 'rust-axum',
    name: 'Rust REST API (Axum)',
    language: 'rust',
    category: 'Rust',
    description: 'Async HTTP API with Axum, Tokio, and JSON support.',
    icon: 'rust',
    entryFile: 'src/main.rs',
    optionsSchema: [
      {
        id: 'edition',
        label: 'Rust Edition',
        type: 'select',
        default: '2021',
        options: [
          { value: '2021', label: '2021 Edition (Stable)' },
          { value: '2024', label: '2024 Edition' },
        ],
      },
      {
        id: 'port',
        label: 'HTTP Port',
        type: 'text',
        default: '3000',
        pattern: '^\\d{1,5}$',
      },
      {
        id: 'includeTracing',
        label: 'Include Tokio Tracing & logging subscriber',
        type: 'checkbox',
        default: true,
      },
    ],
    files: (projectName, options = {}) => {
      const edition = options.edition || '2021';
      const port = options.port || '3000';
      const tracing = options.includeTracing !== false;
      return {
        'Cargo.toml': `[package]
name = "${crateName(projectName)}"
version = "0.1.0"
edition = "${edition}"

[dependencies]
axum = "0.7"
serde_json = "1"
tokio = { version = "1", features = ["full"] }
${tracing ? 'tracing = "0.1"\ntracing-subscriber = { version = "0.3", features = ["env-filter"] }\n' : ''}`,
        'src/main.rs': `use axum::{routing::get, Json, Router};
use serde_json::{json, Value};

#[tokio::main]
async fn main() {
${tracing ? '    tracing_subscriber::fmt::init();\n' : ''}    let app = Router::new()
        .route("/", get(root))
        .route("/health", get(health));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:${port}").await.unwrap();
    println!("Listening on http://{}", listener.local_addr().unwrap());
    axum::serve(listener, app).await.unwrap();
}

async fn root() -> Json<Value> {
    Json(json!({ "message": "Hello from ${projectName} (Axum / Rust ${edition})!" }))
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}
`,
        '.gitignore': `target/\n`,
      };
    },
  },
  {
    id: 'go-cli',
    name: 'Go Console / CLI Module',
    language: 'go',
    category: 'Go',
    description: 'Go module with CLI entry point ready for go run and go build.',
    icon: 'go',
    entryFile: 'main.go',
    optionsSchema: [
      {
        id: 'goVersion',
        label: 'Go Version',
        type: 'select',
        default: '1.23',
        options: [
          { value: '1.23', label: 'Go 1.23 (Latest)' },
          { value: '1.22', label: 'Go 1.22 (Stable)' },
          { value: '1.21', label: 'Go 1.21' },
        ],
      },
      {
        id: 'modulePath',
        label: 'Module Path',
        type: 'text',
        default: '${projectName}',
        description: 'e.g. github.com/user/repo or my-app',
      },
    ],
    files: (projectName, options = {}) => {
      const goVer = options.goVersion || '1.23';
      let mod = (options.modulePath || projectName).replace('${projectName}', projectName).trim();
      if (!mod) mod = slug(projectName);
      return {
        'go.mod': `module ${mod}\n\ngo ${goVer}\n`,
        'main.go': `package main

import (
\t"fmt"
)

func main() {
\tfmt.Printf("Hello from %s (Go %s)!\\n", "${projectName}", "${goVer}")
}
`,
        '.gitignore': `bin/
*.exe
*.exe~
*.dll
*.so
*.dylib
`,
      };
    },
  },
  {
    id: 'go-gin',
    name: 'Go REST API (Gin)',
    language: 'go',
    category: 'Go',
    description: 'HTTP API with Gin. Dependencies are resolved with go mod tidy.',
    icon: 'go',
    entryFile: 'main.go',
    optionsSchema: [
      {
        id: 'goVersion',
        label: 'Go Version',
        type: 'select',
        default: '1.23',
        options: [
          { value: '1.23', label: 'Go 1.23 (Latest)' },
          { value: '1.22', label: 'Go 1.22 (Stable)' },
          { value: '1.21', label: 'Go 1.21' },
        ],
      },
      {
        id: 'modulePath',
        label: 'Module Path',
        type: 'text',
        default: '${projectName}',
      },
      {
        id: 'port',
        label: 'HTTP Port',
        type: 'text',
        default: '8080',
        pattern: '^\\d{1,5}$',
      },
    ],
    files: (projectName, options = {}) => {
      const goVer = options.goVersion || '1.23';
      let mod = (options.modulePath || projectName).replace('${projectName}', projectName).trim();
      if (!mod) mod = slug(projectName);
      const port = options.port || '8080';
      return {
        'go.mod': `module ${mod}\n\ngo ${goVer}\n`,
        'main.go': `package main

import (
\t"net/http"

\t"github.com/gin-gonic/gin"
)

func main() {
\tr := gin.Default()
\tr.GET("/", func(c *gin.Context) {
\t\tc.JSON(http.StatusOK, gin.H{
\t\t\t"message": "Hello from ${projectName} (Gin / Go ${goVer})!",
\t\t\t"status":  "online",
\t\t})
\t})
\tr.GET("/health", func(c *gin.Context) {
\t\tc.JSON(http.StatusOK, gin.H{"status": "ok"})
\t})
\tr.Run("127.0.0.1:${port}")
}
`,
        '.gitignore': `bin/\n*.exe\n`,
      };
    },
    postInitCmd: () => ({ cmd: 'go', args: ['mod', 'tidy'] }),
  },
];
