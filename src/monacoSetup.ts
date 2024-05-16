import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import { registerExtraLanguages } from './utils/extraLanguages';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';

(self as any).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    switch (label) {
      case 'json': return new JsonWorker();
      case 'css': case 'scss': case 'less': return new CssWorker();
      case 'html': case 'handlebars': case 'razor': return new HtmlWorker();
      case 'typescript': case 'javascript': return new TsWorker();
      default: return new EditorWorker();
    }
  },
};
(window as any).monaco = monaco;        // ProblemsView / diagnostics read window.monaco
loader.config({ monaco });
registerExtraLanguages(monaco);          // .vue / .svelte / .prisma (Monaco ships none of them)
