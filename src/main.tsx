import './monacoSetup';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource/jetbrains-mono/400-italic.css';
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
  await hydrateStore();             // ~/.jetide/settings.json -> localStorage, before anything reads it
  await loadLspLanguages();         // the ONE language list lives on the backend
  initTheme();                      // re-apply with the synced theme
  void initExtensions();
  installA11y();
  const { default: App } = await import('./App');   // evaluated AFTER hydration (keymap & co. read localStorage at import)
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
}
void boot();