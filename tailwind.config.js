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
      keyframes: {
        fadeIn: { from: { opacity: '0' }, to: { opacity: '1' } },
        scaleIn: { from: { opacity: '0', transform: 'scale(0.96)' }, to: { opacity: '1', transform: 'scale(1)' } },
        slideDown: { from: { opacity: '0', transform: 'translateY(-6px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
        slideUp: { from: { opacity: '0', transform: 'translateY(6px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
      },
      animation: {
        'fade-in': 'fadeIn 180ms cubic-bezier(0.16, 1, 0.3, 1)',
        'scale-in': 'scaleIn 200ms cubic-bezier(0.16, 1, 0.3, 1)',
        'slide-down': 'slideDown 180ms cubic-bezier(0.16, 1, 0.3, 1)',
        'slide-up': 'slideUp 180ms cubic-bezier(0.16, 1, 0.3, 1)',
      },
      fontFamily: {
        mono: ['"JetBrains Mono"', 'Consolas', 'monospace'],
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
};