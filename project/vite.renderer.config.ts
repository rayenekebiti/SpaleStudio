import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'node:fs';
import { i18nPlugin } from './scripts/i18n/vite-plugin.mjs';

const appVersion = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.conf.json'), 'utf8')).version;

function manualChunks(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined;
  if (id.endsWith('.css')) return undefined;

  const normalized = id.replace(/\\/g, '/');
  const rest = normalized.slice(normalized.lastIndexOf('/node_modules/') + '/node_modules/'.length);
  const pkg = rest.startsWith('@') ? rest.split('/').slice(0, 2).join('/') : rest.split('/')[0];

  if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') return 'v-react';
  if (pkg.startsWith('@xterm/')) return 'v-xterm';
  if (pkg === 'flexlayout-react') return 'v-flexlayout';

  return undefined;
}

export default defineConfig(({ mode }) => ({
  plugins: [i18nPlugin(), react()],
  define: {
    __SPALE_SWARM_DEBUG__: JSON.stringify(mode !== 'production'),
    __SPALE_RELEASE__: JSON.stringify('spalestudio@' + appVersion),
  },
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: mode !== 'production',
    rollupOptions: {
      input: { main: path.resolve(__dirname, 'src/renderer/index.html') },
      output: { manualChunks },
    },
    chunkSizeWarningLimit: 900,
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  server: {
    port: 5180,
    strictPort: false,
  },
}));
