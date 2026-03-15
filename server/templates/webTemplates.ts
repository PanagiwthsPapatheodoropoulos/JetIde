import { slug, type ProjectTemplate } from './types';

export const reactViteTemplate: ProjectTemplate = {
  id: 'ts-react-vite',
  name: 'React + TypeScript (Vite)',
  language: 'typescriptreact',
  category: 'Web & Frontend',
  description: 'Fast modern React application with TypeScript and Vite HMR.',
  icon: 'react',
  entryFile: 'src/App.tsx',
  optionsSchema: [
    {
      id: 'styling',
      label: 'Styling Solution',
      type: 'select',
      default: 'tailwind',
      options: [
        { value: 'tailwind', label: 'Tailwind CSS (Utility classes)' },
        { value: 'css', label: 'Standard CSS Modules' },
      ],
    },
    {
      id: 'packageManager',
      label: 'Package Manager',
      type: 'select',
      default: 'npm',
      options: [
        { value: 'npm', label: 'npm' },
        { value: 'pnpm', label: 'pnpm' },
        { value: 'yarn', label: 'yarn' },
        { value: 'bun', label: 'bun' },
      ],
    },
  ],
  files: (projectName, options = {}) => {
    const withTailwind = (options.styling || 'tailwind') === 'tailwind';
    const pkg = slug(projectName);
    const files: Record<string, string> = {
      'package.json': `{
  "name": "${pkg}",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "lucide-react": "^0.400.0"
  },
  "devDependencies": {
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.0",
    "typescript": "^5.4.5",
    "vite": "^5.3.0"${withTailwind ? ',\n    "tailwindcss": "^3.4.4",\n    "postcss": "^8.4.38",\n    "autoprefixer": "^10.4.19"' : ''}
  }
}
`,
      'tsconfig.json': `{
  "compilerOptions": {
    "target": "ES2020",
    "useDefineForClassFields": true,
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true
  },
  "include": ["src"]
}
`,
      'vite.config.ts': `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
});
`,
      'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${projectName}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
      'src/main.tsx': `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
${withTailwind ? "import './index.css';\n" : ''}
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
`,
      '.gitignore': `node_modules
dist
dist-ssr
*.local
.vscode/*
!.vscode/extensions.json
.idea
`,
    };

    if (withTailwind) {
      files['tailwind.config.js'] = `/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {},
  },
  plugins: [],
}
`;
      files['postcss.config.js'] = `export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
}
`;
      files['src/index.css'] = `@tailwind base;
@tailwind components;
@tailwind utilities;
`;
      files['src/App.tsx'] = `import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6">
      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center shadow-xl space-y-4">
        <div className="w-12 h-12 bg-blue-600/20 text-blue-400 rounded-xl flex items-center justify-center mx-auto border border-blue-500/30">
          <Sparkles className="w-6 h-6" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight">${projectName}</h1>
        <p className="text-slate-400 text-sm">Built with React, TypeScript & Tailwind CSS in JetIDE</p>
        <button
          onClick={() => setCount((c) => c + 1)}
          className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 font-medium rounded-lg shadow transition-colors"
        >
          Count is: {count}
        </button>
      </div>
    </div>
  );
}
`;
    } else {
      files['src/App.tsx'] = `import React, { useState } from 'react';

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem', textAlign: 'center' }}>
      <h1>${projectName}</h1>
      <p>Built with React, TypeScript & Vite in JetIDE</p>
      <button
        onClick={() => setCount((c) => c + 1)}
        style={{ padding: '0.6rem 1.2rem', fontSize: '1rem', cursor: 'pointer', borderRadius: '6px' }}
      >
        Count is: {count}
      </button>
    </div>
  );
}
`;
    }
    return files;
  },
};

export const nodeExpressTemplate: ProjectTemplate = {
  id: 'ts-node-api',
  name: 'Node.js + TypeScript (Express API)',
  language: 'typescript',
  category: 'Backend & APIs',
  description: 'REST API backend with Express, TypeScript, and live reload.',
  icon: 'node',
  entryFile: 'src/index.ts',
  optionsSchema: [
    {
      id: 'nodeVersion',
      label: 'Node.js Target Version',
      type: 'select',
      default: '20',
      options: [
        { value: '20', label: 'Node.js 20 (LTS - Recommended)' },
        { value: '22', label: 'Node.js 22 (LTS)' },
        { value: '18', label: 'Node.js 18' },
      ],
    },
    {
      id: 'moduleFormat',
      label: 'Module System',
      type: 'select',
      default: 'module',
      options: [
        { value: 'module', label: 'ES Modules ("type": "module")' },
        { value: 'commonjs', label: 'CommonJS ("type": "commonjs")' },
      ],
    },
    {
      id: 'port',
      label: 'HTTP Port',
      type: 'text',
      default: '3000',
      pattern: '^\\d{1,5}$',
    },
  ],
  files: (projectName, options = {}) => {
    const isEsm = (options.moduleFormat || 'module') === 'module';
    const port = options.port || '3000';
    const pkg = slug(projectName);
    return {
      'package.json': `{
  "name": "${pkg}",
  "version": "1.0.0",
  "type": "${isEsm ? 'module' : 'commonjs'}",
  "main": "dist/index.js",
  "engines": { "node": ">=${options.nodeVersion || '20'}" },
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "express": "^4.19.2"
  },
  "devDependencies": {
    "@types/express": "^4.17.21",
    "@types/node": "^20.12.7",
    "tsx": "^4.7.2",
    "typescript": "^5.4.5"
  }
}
`,
      'tsconfig.json': `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src/**/*"]
}
`,
      'src/index.ts': `${isEsm ? "import express from 'express';" : "import express = require('express');"}

const app = express();
const PORT = process.env.PORT || ${port};

app.use(express.json());

app.get('/', (req, res) => {
  res.json({ message: 'Hello from ${projectName} API!', status: 'online' });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(\`Server is running at http://localhost:\${PORT}\`);
});
`,
      '.gitignore': `node_modules/
dist/
.env
`,
    };
  },
};

export const nextJsTemplate: ProjectTemplate = {
  id: 'ts-next',
  name: 'Next.js (App Router, TypeScript)',
  language: 'typescriptreact',
  category: 'Web & Frontend',
  description: 'Modern Next.js application with TypeScript, routing, and styling.',
  icon: 'react',
  entryFile: 'app/page.tsx',
  optionsSchema: [
    {
      id: 'router',
      label: 'Router Architecture',
      type: 'select',
      default: 'app',
      options: [
        { value: 'app', label: 'App Router (Recommended for Next.js 14/15)' },
        { value: 'pages', label: 'Pages Router (Classic)' },
      ],
    },
    {
      id: 'tailwind',
      label: 'Include Tailwind CSS',
      type: 'checkbox',
      default: true,
    },
    {
      id: 'packageManager',
      label: 'Package Manager',
      type: 'select',
      default: 'npm',
      options: [
        { value: 'npm', label: 'npm' },
        { value: 'pnpm', label: 'pnpm' },
        { value: 'yarn', label: 'yarn' },
      ],
    },
  ],
  files: (projectName, options = {}) => {
    const isApp = (options.router || 'app') === 'app';
    const withTailwind = options.tailwind !== false;
    const pkg = slug(projectName);

    const files: Record<string, string> = {
      'package.json': `{
  "name": "${pkg}",
  "private": true,
  "version": "0.1.0",
  "scripts": { "dev": "next dev", "build": "next build", "start": "next start" },
  "dependencies": { "next": "^14.2.0", "react": "^18.3.1", "react-dom": "^18.3.1" },
  "devDependencies": {
    "@types/node": "^20.12.7",
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "typescript": "^5.4.5"${withTailwind ? ',\n    "tailwindcss": "^3.4.4",\n    "postcss": "^8.4.38",\n    "autoprefixer": "^10.4.19"' : ''}
  }
}
`,
      'tsconfig.json': `{
  "compilerOptions": {
    "target": "ES2017", "lib": ["dom", "dom.iterable", "esnext"], "allowJs": true, "skipLibCheck": true, "strict": true,
    "noEmit": true, "esModuleInterop": true, "module": "esnext", "moduleResolution": "bundler", "resolveJsonModule": true,
    "isolatedModules": true, "jsx": "preserve", "incremental": true, "plugins": [{ "name": "next" }]
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
`,
      'next.config.mjs': `/** @type {import('next').NextConfig} */\nconst nextConfig = {};\nexport default nextConfig;\n`,
      '.gitignore': `node_modules\n.next\nout\n.env*.local\nnext-env.d.ts\n`,
    };

    if (withTailwind) {
      files['tailwind.config.js'] = `/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {},
  },
  plugins: [],
};
`;
      files['postcss.config.js'] = `module.exports = {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
`;
    }

    if (isApp) {
      if (withTailwind) {
        files['app/globals.css'] = `@tailwind base;\n@tailwind components;\n@tailwind utilities;\n`;
      }
      files['app/layout.tsx'] = `${withTailwind ? "import './globals.css';\n" : ''}export const metadata = { title: '${projectName}' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="${withTailwind ? 'bg-slate-950 text-white min-h-screen' : ''}">{children}</body>
    </html>
  );
}
`;
      files['app/page.tsx'] = `export default function Home() {
  return (
    <main style={{ fontFamily: 'system-ui', padding: '2rem' }}>
      <h1>${projectName}</h1>
      <p>Created with JetIDE using Next.js App Router</p>
    </main>
  );
}
`;
    } else {
      if (withTailwind) files['styles/globals.css'] = `@tailwind base;\n@tailwind components;\n@tailwind utilities;\n`;
      files['pages/_app.tsx'] = `${withTailwind ? "import '../styles/globals.css';\n" : ''}import type { AppProps } from 'next/app';

export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
`;
      files['pages/index.tsx'] = `export default function Home() {
  return (
    <main style={{ fontFamily: 'system-ui', padding: '2rem' }}>
      <h1>${projectName}</h1>
      <p>Created with JetIDE using Next.js Pages Router</p>
    </main>
  );
}
`;
    }
    return files;
  },
};
