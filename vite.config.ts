import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  root: '.',
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8787' },
    // None of these hold client source. The Python venv and Whisper models are
    // large, and .agents receives rapid evidence writes during browser checks;
    // watching them crashed Vite's file watcher on Windows (node 0xC0000409).
    watch: {
      ignored: ['**/.venv/**', '**/models/**', '**/.agents/**', '**/dist/**'],
    },
  },
  build: { outDir: 'dist/client' },
});
