import type { Config } from 'tailwindcss';
import forms from '@tailwindcss/forms';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        cafe: {
          ink: '#20342d',
          leaf: '#527564',
          cream: '#f7f5f0',
          sand: '#e9e3d8',
          copper: '#c8794e',
          muted: '#797d76',
        },
      },
      boxShadow: {
        card: '0 12px 32px rgba(31, 45, 38, 0.07)',
      },
    },
  },
  plugins: [forms],
} satisfies Config;
