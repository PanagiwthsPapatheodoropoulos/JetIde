# JetIDE

A desktop IDE built with **Tauri v2 (Rust)**, **TypeScript / Node.js**, **React 18**, and **Monaco Editor**.

I am on a journey to make JetIDE my main IDE—eventually replacing all other IDEs I use.

> **Portfolio Notice:** This repository is a personal portfolio project. Feedback and issue reports are welcome, and mentions with attribution are permitted, but claiming this work as your own or redistributing it is prohibited. See [LICENSE](LICENSE).

---

## Architecture

JetIDE uses a hybrid **Rust + TypeScript** architecture:

- **Desktop Shell & Native Server (`src-tauri/`)**
  - Tauri v2 desktop window host with OS-keyring secret sealing (`keyring`), strict CSP, and deep-link/file-association support.
  - Axum HTTP/WebSocket front door (`src-tauri/src/server/`) handling origin & session-token/cookie auth (`auth.rs`), workspace trust boundaries (`trust.rs`), encoding-aware file I/O (`fileio.rs`), `notify` file watching (`watch.rs`), local file history snapshots (`history.rs`), settings persistence (`store.rs`), and native PTY terminal sessions via `portable-pty` (`pty.rs`).
  - Reverse HTTP & WebSocket proxy (`proxy.rs`) forwarding specialized routes to the internal Node backend.
- **Language, Git & DevTools Backend (`server/`)**
  - Multi-language LSP management (`server/lsp/`), workspace indexing, and project templates (`server/projects/`, `server/templates/`).
  - Git operations, diffing, merge/rebase, and askpass handling (`server/services/gitService.ts`, `server/routes/git/`).
  - Database explorer & read-only SQL guard (`server/devtools/`), HTTP endpoint tester, AI assistant integration (`server/ai/`), and DevContainer support.
  - Isolated extension host (`server/extHost/`) supporting VS Code-compatible extensions, sandboxed webviews with strict CSP, and encrypted secret storage (`~/.jetide/ext-secrets/`).
- **Frontend (`src/`)**
  - React 18 + Tailwind CSS + Monaco Editor with code-split tool windows (Project Tree, Commit, Structure, Bookmarks, Build Tools, Extensions, TODO), diff/PDF/image viewers, and integrated xterm.js terminal.

---

## Tech Stack

- **Desktop & Native Backend:** Rust, Tauri v2, Axum, Tokio, `portable-pty`, `notify`, `encoding_rs`, `chardetng`, `keyring`
- **Backend Services:** TypeScript, Node.js (`>= 22.13`), `ws`, `typescript-language-server`, `pyright`, `vscode-langservers-extracted`, `yaml-language-server`, `bash-language-server`, `@tailwindcss/language-server`, `pg`, `mysql2`
- **Frontend:** React 18, Vite, Monaco Editor, xterm.js, Tailwind CSS, Lucide Icons

---

## Development & Build

### Prerequisites
- Node.js `>= 22.13`
- Rust toolchain (`cargo` / `rustc`) and Tauri v2 system prerequisites (WebView2 on Windows)
- Git

### Commands

```bash
# Install dependencies
npm install

# Run frontend + backend in dev mode
npm run dev

# Run Tauri desktop app in dev mode
npm run tauri:dev

# Typecheck frontend & server
npm run typecheck

# Run test suites
npm test
cargo test --manifest-path src-tauri/Cargo.toml

# Build production Tauri desktop app & installers
npm run tauri:build
```

---

## Issues & Feedback

Bug reports, suggestions, and feedback are welcome via GitHub Issues.

## License

Copyright (c) 2026 Panagiwths Papatheodoropoulos. All Rights Reserved.  
Strictly for personal portfolio showcase and personal non-commercial evaluation. See [LICENSE](LICENSE) for full terms.
