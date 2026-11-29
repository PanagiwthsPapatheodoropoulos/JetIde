//! Port of server/fs/excludes.ts (tree hiding, heavy-folder detection, Settings > "Excluded folders").
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

const HIDDEN: &[&str] = &[
    "node_modules", ".git", ".jetide", ".cache", "dist-electron", "__pycache__", ".pytest_cache", ".DS_Store",
    ".classpath", ".project", ".settings", ".factorypath",
];
const HEAVY: &[&str] = &[
    "node_modules", "dist", "dist-electron", "coverage", "__pycache__", "site-packages", ".git", ".svn", ".hg", ".jetide",
    ".idea", ".gradle", ".venv", ".cache", ".next", ".nuxt", ".turbo", ".parcel-cache", ".angular", ".pytest_cache",
    ".mypy_cache", ".ruff_cache", ".tox", ".m2", ".settings",
];
/// names that are build OUTPUT in one ecosystem and ordinary source in another
const AMBIGUOUS: &[&str] = &["bin", "obj", "build", "out", "target", "env", "venv", "vendor"];

#[derive(Default)]
struct User {
    names: Vec<String>,
    paths: Vec<String>,
}
static USER: RwLock<User> = RwLock::new(User { names: Vec::new(), paths: Vec::new() });

pub fn always_hidden(name: &str) -> bool {
    HIDDEN.contains(&name)
}

/// Settings > "Excluded folders": "dist, *.generated, src/legacy" (comma or newline separated, max 50)
pub fn set_user(list: &str) {
    let items: Vec<String> = list
        .split(|c| c == ',' || c == '\n')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(50)
        .collect();
    let mut u = USER.write().unwrap_or_else(|e| e.into_inner());
    u.names = items.iter().filter(|g| !g.contains('/')).map(|g| g.to_lowercase()).collect();
    u.paths = items.iter().filter(|g| g.contains('/')).map(|g| g.trim_matches('/').to_lowercase()).collect();
}

/// `*` = anything except '/', `?` = one char except '/', anchored, case-insensitive (callers lowercase)
fn wild(p: &[char], s: &[char]) -> bool {
    match p.first() {
        None => s.is_empty(),
        Some('*') => {
            let mut i = 0;
            loop {
                if wild(&p[1..], &s[i..]) {
                    return true;
                }
                if i >= s.len() || s[i] == '/' {
                    return false;
                }
                i += 1;
            }
        }
        Some('?') => !s.is_empty() && s[0] != '/' && wild(&p[1..], &s[1..]),
        Some(c) => !s.is_empty() && s[0] == *c && wild(&p[1..], &s[1..]),
    }
}
fn glob(pat: &str, s: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    let t: Vec<char> = s.to_lowercase().chars().collect();
    wild(&p, &t)
}

pub fn is_user_excluded(name: &str) -> bool {
    let u = USER.read().unwrap_or_else(|e| e.into_inner());
    u.names.iter().any(|p| glob(p, name))
}

fn names_of(dir: &Path) -> Vec<String> {
    static C: OnceLock<Mutex<HashMap<PathBuf, (Instant, Vec<String>)>>> = OnceLock::new();
    let cache = C.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some((t, v)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(dir) {
        if t.elapsed() < Duration::from_secs(5) {
            return v.clone();
        }
    }
    let names: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
        .unwrap_or_default();
    let mut g = cache.lock().unwrap_or_else(|e| e.into_inner());
    if g.len() > 500 {
        g.clear();
    }
    g.insert(dir.to_path_buf(), (Instant::now(), names.clone()));
    names
}

fn ambiguous(name: &str, parent: &Path) -> bool {
    let names = names_of(parent);
    let lower: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
    let has = |f: &[&str]| lower.iter().any(|n| f.contains(&n.as_str()));
    let proj = |n: &str| [".csproj", ".fsproj", ".vbproj"].iter().any(|e| n.len() > e.len() && n.ends_with(e));
    let sln = |n: &str| n.len() > 4 && n.ends_with(".sln");
    match name {
        "bin" => has(&["pom.xml", "build.gradle", "build.gradle.kts"]) || lower.iter().any(|n| proj(n) || sln(n)),
        "obj" => lower.iter().any(|n| proj(n) || sln(n)),
        "build" => has(&[
            "pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "cmakelists.txt",
            "package.json", "cargo.toml", "setup.py", "pyproject.toml", "meson.build",
        ]),
        "out" => {
            has(&["pom.xml", "build.gradle", "build.gradle.kts", "cmakelists.txt", "package.json", ".idea"])
                || lower.iter().any(|n| (n.starts_with("tsconfig") && n.ends_with(".json")) || (n.len() > 4 && n.ends_with(".iml")))
        }
        "target" => has(&["pom.xml", "cargo.toml", "build.sbt"]),
        "env" | "venv" => parent.join(name).join("pyvenv.cfg").exists(),
        "vendor" => names.iter().any(|n| n == "composer.json" || n == "Gemfile"),
        _ => false,
    }
}

/// Pass `parent` (the folder that CONTAINS `name`) for the context-aware answer; without it the conservative answer is returned.
pub fn is_excluded_dir(name: &str, parent: Option<&Path>) -> bool {
    if HEAVY.contains(&name) || is_user_excluded(name) {
        return true;
    }
    if !AMBIGUOUS.contains(&name) {
        return false;
    }
    match parent {
        None => true,
        Some(p) => ambiguous(name, p),
    }
}

pub fn is_excluded_path(rel: &str, root: Option<&Path>) -> bool {
    let n = rel.replace('\\', "/");
    let mut cur: Option<PathBuf> = root.map(Path::to_path_buf);
    for part in n.split('/').filter(|p| !p.is_empty()) {
        if is_excluded_dir(part, cur.as_deref()) || always_hidden(part) {
            return true;
        }
        if let Some(c) = cur.as_mut() {
            c.push(part);
        }
    }
    let u = USER.read().unwrap_or_else(|e| e.into_inner());
    u.paths.iter().any(|p| glob(p, &n))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_globs_and_hidden_dirs() {
        assert!(always_hidden("node_modules"));
        assert!(!always_hidden("src"));
        set_user("*.generated, src/legacy, src/legacy/*");
        assert!(is_user_excluded("foo.generated"));
        assert!(!is_user_excluded("foo.ts"));
        assert!(is_excluded_path("src/legacy", None));
        assert!(is_excluded_path("src/legacy/old.ts", None));
        assert!(!is_excluded_path("src/app/main.ts", None));
        set_user("");
    }
}
