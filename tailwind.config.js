/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Be Vietnam Pro"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        serif: ['"Times New Roman"', 'Times', 'Tinos', 'serif'],
        times: ['"Times New Roman"', 'Times', 'Tinos', 'serif'],
      },
      colors: {
        brand: {
          50: 'var(--teal-soft)',
          100: 'var(--teal-soft)',
          500: 'var(--teal)',
          600: 'var(--teal)',
          700: 'var(--teal-hover)',
          900: 'var(--side)',
        },
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        'surface-muted': 'var(--surface-muted)',
        line: 'var(--line)',
        'line-strong': 'var(--line-strong)',
        ink: 'var(--ink)',
        'ink-2': 'var(--ink-2)',
        mute: 'var(--mute)',
        teal: {
          DEFAULT: 'var(--teal)',
          hover: 'var(--teal-hover)',
          soft: 'var(--teal-soft)',
        },
        flame: {
          DEFAULT: 'var(--flame)',
          soft: 'var(--flame-soft)',
        },
        fuel: {
          DEFAULT: 'var(--fuel)',
          soft: 'var(--fuel-soft)',
        },
        ok: {
          DEFAULT: 'var(--ok)',
          soft: 'var(--ok-soft)',
        },
      },
      borderRadius: {
        sm: 'var(--radius-sm)',
        md: 'var(--radius-md)',
      },
    },
  },
  plugins: [],
};
