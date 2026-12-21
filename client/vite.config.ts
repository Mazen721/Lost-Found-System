import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

const REACT_VENDOR_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-router',
  'react-router-dom',
  '@remix-run/router',
  'scheduler',
]);

const QUERY_VENDOR_PACKAGES = new Set([
  '@tanstack/react-query',
  '@tanstack/query-core',
]);

// clsx is shared by the app shell and Recharts; pin it to the eager React
// vendor chunk so the entry never imports from the lazy Recharts chunk.
const REACT_VENDOR_SHARED_PACKAGES = new Set(['clsx']);

const RECHARTS_PACKAGES = new Set([
  'recharts',
  'recharts-scale',
  'react-smooth',
  'victory-vendor',
]);

function manualChunks(id: string): string | undefined {
  const normalizedId = id.replace(/\\/g, '/');
  const match = normalizedId.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  const packageName = match?.[1];
  if (!packageName) return undefined;

  if (RECHARTS_PACKAGES.has(packageName)) return 'recharts';
  if (QUERY_VENDOR_PACKAGES.has(packageName)) return 'query-vendor';
  if (packageName.startsWith('@radix-ui/')) return 'radix-ui';
  if (REACT_VENDOR_PACKAGES.has(packageName) || REACT_VENDOR_SHARED_PACKAGES.has(packageName)) {
    return 'react-vendor';
  }
  return undefined;
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks,
      },
    },
  },
});
