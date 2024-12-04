const CACHE_KEY = 'jetide_lsp_languages_cache';

const DEFAULT_LANGUAGES = [
  'java', 'python', 'typescript', 'javascript', 'typescriptreact', 'javascriptreact', 'rust', 'go', 'csharp',
  'html', 'css', 'scss', 'less', 'json', 'tailwindcss', 'cpp', 'c', 'yaml', 'shell',
  'kotlin', 'lua', 'ruby', 'php', 'swift', 'dart',
];

const DEFAULT_ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  jsx: 'javascriptreact',
  tsx: 'typescriptreact',
  javascriptreact: 'typescript',
  typescriptreact: 'typescript',
  javascript: 'typescript',
  py: 'python',
  rs: 'rust',
  golang: 'go',
  cs: 'csharp',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  yml: 'yaml',
};

function loadCached(): { languages: string[]; aliases: Record<string, string> } {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.languages) && parsed?.aliases) {
        return parsed;
      }
    }
  } catch {}
  return { languages: DEFAULT_LANGUAGES, aliases: DEFAULT_ALIASES };
}

const initial = loadCached();
export const LSP_LANGS = new Set<string>(initial.languages);
export const LSP_LANG_LIST: string[] = Array.from(initial.languages);
export const getLanguageModes = (): string[] => Array.from(LSP_LANGS);
let aliasMap: Record<string, string> = { ...initial.aliases };

export function serverKeyOf(lang: string): string {
  if (!lang) return '';
  const lower = lang.toLowerCase();
  return aliasMap[lower] || lower;
}

export async function loadLspLanguages(): Promise<void> {
  try {
    const res = await fetch('/api/lsp/languages');
    const d = await res.json();
    if (d?.success && Array.isArray(d.languages)) {
      LSP_LANGS.clear();
      d.languages.forEach((l: string) => LSP_LANGS.add(l));
      LSP_LANG_LIST.splice(0, LSP_LANG_LIST.length, ...LSP_LANGS);   // providers are registered after this runs (main.tsx awaits it)
      if (d.aliases && typeof d.aliases === 'object') {
        aliasMap = { ...DEFAULT_ALIASES, ...d.aliases };
      }
      const monaco = (window as any).monaco;       // user-defined languages Monaco has never heard of
      if (monaco && Array.isArray(d.custom)) {
        const known = new Set(monaco.languages.getLanguages().map((l: any) => l.id));
        for (const c of d.custom) if (!known.has(c.id)) monaco.languages.register({ id: c.id, extensions: c.extensions, filenames: c.filenames });
      }
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ languages: Array.from(LSP_LANGS), aliases: aliasMap }));
      } catch {}
    }
  } catch {}
}