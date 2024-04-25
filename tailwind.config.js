const TOKENS = ['bg','sidebar','panel','bar','border','borderLight','hover','active','activeBorder','blue','green','amber','red','purple','cyan','text','textMuted','textDim','gutter','gutterText','menu','selection','strong','vcsModified','vcsAdded','vcsUntracked','vcsIgnored','vcsNew','vcsDeleted',
  'titlebar','titlebarText','titlebarBorder','statusbar','statusbarText','statusbarBorder',
  'tabActive','tabInactive','tabActiveText','tabInactiveText','tabActiveBorder',
  'input','inputText','inputBorder','inputPlaceholder','badge','badgeText',
  'scrollbar','scrollbarHover','scrollbarActive'];
const jb = Object.fromEntries(TOKENS.map((t) => [t, `rgb(var(--jb-${t}) / <alpha-value>)`]));

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: { jb },
      // `text-white` in this codebase means "strong foreground": make it follow the theme
      textColor: { white: 'rgb(var(--jb-strong) / <alpha-value>)' },
      keyframes: { fadeIn: { from: { opacity: 0 }, to: { opacity: 1 } } },
      animation: { 'fade-in': 'fadeIn 150ms ease-out' },
      fontFamily: {
        mono: ['"JetBrains Mono"', 'Consolas', 'monospace'],
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
};