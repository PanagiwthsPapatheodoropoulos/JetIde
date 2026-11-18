import { postJson } from './api';
import { exportKeymap, importKeymap } from './keymap';
import { refreshInstalled, selectTheme } from '../theme/themeManager';
import { validateSetting, SCHEMA } from './editorSettings';

export interface Pack {
  format: 'jetide-pack/1';
  name: string; description?: string; author?: string;
  settings?: Record<string, unknown>;
  themeId?: string;
  themeExtension?: { namespace: string; name: string };
  keymap?: Record<string, string>;
}
const PROFILES_KEY = 'jetide_profiles';
const DANGEROUS_SETTING_KEY_RE = /(?:path|home|executable|command|formatter|terminalprofile)/i;
const PORTABLE_SETTINGS = [
  'fontSize', 'fontFamily', 'tabSize', 'lspIdleMinutes', 'autoSave', 'autoSaveDelay', 'formatOnSave', 'inlayHints',
  ...Object.keys(SCHEMA).filter((k) => !DANGEROUS_SETTING_KEY_RE.test(k)),
];   // strictly whitelisted: never machine paths, formatters, terminal profiles or executables

export const loadProfiles = (): Pack[] => { try { const v = JSON.parse(localStorage.getItem(PROFILES_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
export const saveProfiles = (p: Pack[]) => { try { localStorage.setItem(PROFILES_KEY, JSON.stringify(p)); } catch {} };

export function snapshotPack(name: string, description = ''): Pack {
  let raw: Record<string, unknown> = {};
  try { raw = JSON.parse(localStorage.getItem('jetide_settings') || '{}'); } catch {}
  const settings = Object.fromEntries(PORTABLE_SETTINGS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
  return { format: 'jetide-pack/1', name, description, settings, themeId: localStorage.getItem('jetide_theme') || undefined, keymap: exportKeymap() };
}

export function validatePack(raw: any): Pack {
  if (!raw || raw.format !== 'jetide-pack/1' || typeof raw.name !== 'string' || !raw.name.trim()) throw new Error('Not a JetIDE pack (expected format "jetide-pack/1" with a name)');
  const ext = raw.themeExtension;
  let safeSettings: Record<string, unknown> | undefined;
  if (raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)) {
    safeSettings = {};
    for (const [k, v] of Object.entries(raw.settings)) {
      if (PORTABLE_SETTINGS.includes(k) && !DANGEROUS_SETTING_KEY_RE.test(k)) {
        safeSettings[k] = v;
      }
    }
  }
  return {
    format: 'jetide-pack/1', name: raw.name.trim().slice(0, 80),
    description: typeof raw.description === 'string' ? raw.description.slice(0, 300) : undefined,
    author: typeof raw.author === 'string' ? raw.author.slice(0, 80) : undefined,
    settings: safeSettings,
    themeId: typeof raw.themeId === 'string' ? raw.themeId : undefined,
    themeExtension: ext && /^[\w.-]+$/.test(ext.namespace) && /^[\w.-]+$/.test(ext.name) ? { namespace: ext.namespace, name: ext.name } : undefined,
    keymap: raw.keymap && typeof raw.keymap === 'object' ? raw.keymap : undefined,
  };
}

export async function applyPack(p: Pack): Promise<string> {
  const notes: string[] = [];
  if (p.settings) {
    let cur: Record<string, unknown> = {};
    try { cur = JSON.parse(localStorage.getItem('jetide_settings') || '{}'); } catch {}
    for (const k of PORTABLE_SETTINGS) {
      const v = p.settings[k];
      if (v === undefined) continue;
      if (SCHEMA[k]) {
        cur[k] = validateSetting(k, v);
        continue;
      }
      if (k === 'fontSize' && !(parseFloat(String(v)) >= 8 && parseFloat(String(v)) <= 48)) continue;
      if (k === 'tabSize' && ![2, 4, 8].includes(Number(v))) continue;
      if (k === 'fontFamily' && (typeof v !== 'string' || v.length > 200)) continue;
      if (k === 'lspIdleMinutes' && !(Number(v) >= 0 && Number(v) <= 1440)) continue;
      if (k === 'autoSave' && !['afterDelay', 'onFocusLoss', 'off'].includes(String(v))) continue;
      if (k === 'autoSaveDelay' && !(Number(v) >= 100 && Number(v) <= 10000)) continue;
      if (k === 'formatOnSave' || k === 'inlayHints') { cur[k] = Boolean(v); continue; }
      cur[k] = v;
    }
    localStorage.setItem('jetide_settings', JSON.stringify(cur));
    window.dispatchEvent(new CustomEvent('jetide:settings-changed'));
  }
  if (p.keymap) importKeymap(p.keymap);
  if (p.themeExtension) {
    try {
      const d = await postJson<{ installed?: Array<{ id: string }> }>('/api/themes/install', { extension: p.themeExtension });
      await refreshInstalled();
      if (d.installed?.[0]) selectTheme(d.installed[0].id);
    } catch (e: any) { notes.push(`theme not installed (${e.message})`); }
  } else if (p.themeId) selectTheme(p.themeId);
  return `Applied "${p.name}"${notes.length ? ' - ' + notes.join('; ') : ''}`;
}