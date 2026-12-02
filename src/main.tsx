import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { installBackendWatchdog } from './utils/backend';
import { hydrateStore } from './utils/persistStore';
import { loadLspLanguages } from './utils/lspLanguages';
import { installA11y } from './utils/a11y';
import { installErrorReporting } from './utils/reportError';
import { initTheme } from './theme/themeManager';
import { initExtensions } from './utils/extensions';

async function boot() {
  installBackendWatchdog();
  installErrorReporting();
  initTheme();                      // instant, from the local cache (no flash)
  try { await hydrateStore(); } catch (e) { console.error('settings hydrate failed', e); }
  try { await loadLspLanguages(); } catch (e) { console.error('language list failed', e); }
  initTheme();                      // re-apply with the synced theme
  void initExtensions();
  installA11y();
  const { default: App } = await import('./App');   // evaluated AFTER hydration (keymap & co. read localStorage at import)
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
  const loadExtraFonts = () => {
    void import('@fontsource/inter/700.css');
    void import('@fontsource/jetbrains-mono/600.css');
    void import('@fontsource/jetbrains-mono/700.css');
    void import('@fontsource/jetbrains-mono/400-italic.css');
  };
  if (typeof (window as any).requestIdleCallback === 'function') {
    (window as any).requestIdleCallback(loadExtraFonts, { timeout: 2000 });
  } else {
    setTimeout(loadExtraFonts, 1500);
  }
}
void boot();