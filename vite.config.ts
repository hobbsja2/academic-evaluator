import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const MIN_PORT = 1024;
const MAX_PORT = 65535;

// npm run dev (scripts/dev-supervisor.ts) passes the resolved ports; a standalone
// `vite` uses the defaults. Only process.env is read, so no .env secrets load here.
function readPort(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new Error(`${name} must be an integer from ${MIN_PORT} to ${MAX_PORT}`);
  }
  return port;
}

const apiPort = readPort('PORT', 8787);
const supervisorPort = readPort('SUPERVISOR_PORT', 8786);
const uiPort = readPort('UI_PORT', 5173);

export default defineConfig({
  plugins: [react()],
  root: '.',
  server: {
    port: uiPort,
    // The supervisor's control endpoint only accepts this exact UI origin.
    strictPort: true,
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
      '/supervisor': `http://127.0.0.1:${supervisorPort}`,
    },
    // None of these hold client source. The Python venv and Whisper models are
    // large, and .agents receives rapid evidence writes during browser checks;
    // watching them crashed Vite's file watcher on Windows (node 0xC0000409).
    watch: {
      ignored: ['**/.venv/**', '**/models/**', '**/.agents/**', '**/dist/**', '**/logs/**'],
    },
  },
  build: { outDir: 'dist/client' },
});
