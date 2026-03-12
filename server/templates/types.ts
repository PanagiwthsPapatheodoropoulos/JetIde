export interface TemplateOptionChoice {
  value: string;
  label: string;
}

export interface TemplateOption {
  id: string;
  label: string;
  type: 'select' | 'text' | 'checkbox';
  default: string | boolean;
  options?: TemplateOptionChoice[];
  description?: string;
  /** Optional regex source a text value must match (placeholder `${projectName}` is tested as "x"). */
  pattern?: string;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  description: string;
  icon: string;
  entryFile: string;
  /** Created by a dedicated endpoint (e.g. 'spring-initializr'), not from `files`. */
  remote?: string;
  optionsSchema?: TemplateOption[];
  files: (projectName: string, options?: Record<string, any>) => Record<string, string>;
  postInitCmd?: (targetDir: string, options?: Record<string, any>) => { cmd: string; args: string[] } | null;
  /** Run postInitCmd BEFORE `git init` (generators such as `flutter create` / React Native `init` want an empty folder). */
  postInitFirst?: boolean;
  postInitTimeoutMs?: number;
}

export const slug = (n: string) => n.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
export const SAFE_PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const TEXT_OK = /^[A-Za-z0-9_.\-\/@:${} ]{0,100}$/;
export const csNs = (n: string) => n.split('.').map((s) => { const t = s.replace(/[^A-Za-z0-9_]/g, '_'); return /^\d/.test(t) ? `_${t}` : t || '_'; }).join('.');
export const crateName = (n: string) => { const s = slug(n); return /^\d/.test(s) ? `_${s}` : s; };

/** Only schema-declared options survive; selects must be a listed choice, text must be plain and match its pattern. */
export function sanitizeOptions(tmpl: ProjectTemplate, raw: unknown): Record<string, any> {
  const src: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, any> = {};
  for (const opt of tmpl.optionsSchema ?? []) {
    const v = src[opt.id];
    if (v === undefined) { out[opt.id] = opt.default; continue; }
    if (opt.type === 'checkbox') { out[opt.id] = v === true || v === 'true'; continue; }
    const s = String(v).trim();
    if (opt.type === 'select') {
      if (!opt.options?.some((o) => o.value === s)) throw new Error(`Invalid value for "${opt.label}"`);
    } else if (!TEXT_OK.test(s) || (opt.pattern && !new RegExp(opt.pattern).test(s.replace('${projectName}', 'x')))) {
      throw new Error(`Invalid value for "${opt.label}"`);
    }
    out[opt.id] = s;
  }
  return out;
}
