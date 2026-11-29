import type { Config } from 'tailwindcss'

const withAlpha = (varName: string) => `rgb(var(${varName}) / <alpha-value>)`

export default {
  darkMode: 'class',
  content: ['./src/renderer/**/*.{html,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        pm: {
          bg: withAlpha('--pm-bg-rgb'),
          surface: withAlpha('--pm-surface-rgb'),
          elevated: withAlpha('--pm-surface-elevated-rgb'),
          muted: withAlpha('--pm-surface-muted-rgb'),
          border: withAlpha('--pm-border-rgb'),
          'border-strong': withAlpha('--pm-border-strong-rgb'),
          text: withAlpha('--pm-text-rgb'),
          'text-secondary': withAlpha('--pm-text-secondary-rgb'),
          'text-muted': withAlpha('--pm-text-muted-rgb'),
          accent: withAlpha('--pm-accent-rgb'),
          'accent-hover': withAlpha('--pm-accent-hover-rgb')
        }
      }
    }
  },
  plugins: []
} satisfies Config
