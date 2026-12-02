import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) return undefined;
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/xlsx/')) {
            return 'vendor-xlsx';
          }
          if (
            normalized.includes('/node_modules/recharts/') ||
            normalized.includes('/node_modules/victory-vendor/') ||
            normalized.includes('/node_modules/d3-')
          ) {
            return 'vendor-charts';
          }
          if (normalized.includes('/node_modules/@supabase/')) {
            return 'vendor-supabase';
          }
          if (normalized.includes('/node_modules/html-to-image/')) {
            return 'vendor-capture';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    watch: {
      ignored: ['**/public/**', '**/*.png', '**/*.jpg', '**/*.jpeg', '**/*.ttf', '**/*.woff', '**/*.woff2', '**/*.ico'],
    },
  },
});
