// Development supervisor for `npm run dev`. Runs the API and Vite as child processes,
// logs every child exit with its meaning, restarts after a crash (with crash-loop
// protection), restarts the API on source edits, and serves a loopback control
// endpoint that the UI reaches through Vite's /supervisor proxy.
import { join } from "node:path";
import type { Server } from "node:http";
import { ChildSupervisor, type ChildSpec } from "./dev-supervisor/child-supervisor.js";
import { startControlServer } from "./dev-supervisor/control-server.js";
import { startSourceWatcher, type SourceWatcher } from "./dev-supervisor/source-watcher.js";
import {
  loadSupervisorConfig,
  SHUTDOWN_GRACE_MS,
  WATCHED_DIRS,
  WATCHED_EXTENSIONS,
  type SupervisorConfig
} from "./dev-supervisor/supervisor-config.js";
import { createSupervisorLog, errorCodeOf, type SupervisorLog } from "./dev-supervisor/supervisor-log.js";

const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];

function apiSpec(config: SupervisorConfig): ChildSpec {
  return {
    name: "api",
    command: process.execPath,
    args: ["--import", "tsx", "src/server/index.ts"],
    cwd: config.repoRoot,
    env: { ...process.env, PORT: String(config.apiPort) },
    host: "127.0.0.1",
    port: config.apiPort,
    exitEvent: "backend_child_exited",
    portInUseHint: `Another program (an older npm run dev?) is using port ${config.apiPort}. Stop it, then select Restart service.`,
    giveUpWhenNotReady: true
  };
}

function viteSpec(config: SupervisorConfig): ChildSpec {
  return {
    name: "vite",
    command: process.execPath,
    args: [join(config.repoRoot, "node_modules", "vite", "bin", "vite.js")],
    cwd: config.repoRoot,
    env: {
      ...process.env,
      PORT: String(config.apiPort),
      SUPERVISOR_PORT: String(config.supervisorPort),
      UI_PORT: String(config.uiPort)
    },
    host: "localhost",
    port: config.uiPort,
    exitEvent: "vite_child_exited",
    portInUseHint: `Another program (an older npm run dev?) is using port ${config.uiPort}. Stop it, then run npm run dev again.`,
    // The UI has no restart control for Vite, so stopping it would leave nothing to click.
    giveUpWhenNotReady: false
  };
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise());
    server.closeAllConnections();
  });
}

const config = loadSupervisorConfig();
const log: SupervisorLog = createSupervisorLog(config.logFile);
const api = new ChildSupervisor(apiSpec(config), log);
const vite = new ChildSupervisor(viteSpec(config), log);
let shuttingDown = false;
let watcher: SourceWatcher | null = null;

log.write("info", "supervisor_starting", {
  pid: process.pid, apiPort: config.apiPort, supervisorPort: config.supervisorPort, uiPort: config.uiPort
});

const server: Server = await startControlServer({
  port: config.supervisorPort,
  uiPort: config.uiPort,
  log,
  getStatus: () => ({ api: api.status(), vite: vite.status() }),
  restartApi: async () => ({ api: await api.restartManual(), vite: vite.status() }),
  isShuttingDown: () => shuttingDown
}).catch((error: unknown): never => {
  const errorCode = errorCodeOf(error);
  const event = errorCode === "EADDRINUSE" ? "supervisor_port_in_use" : "supervisor_listen_failed";
  log.write("error", event, { port: config.supervisorPort, errorCode, hint: "Another npm run dev may still be running." });
  process.exit(1);
});
log.write("info", "supervisor_listening", { host: "127.0.0.1", port: config.supervisorPort });

/** Idempotent: the first signal wins, later ones are ignored. */
async function shutdown(reason: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.write("info", "supervisor_shutdown_started", { reason });
  watcher?.close();
  // A closed console ends this process within seconds, so there is no grace period then.
  const graceMs = reason === "SIGHUP" ? 0 : SHUTDOWN_GRACE_MS;
  await Promise.all([api.stop(graceMs), vite.stop(graceMs)]);
  await closeServer(server);
  log.write("info", "supervisor_shutdown", { reason });
  process.exit(0);
}

for (const signal of SHUTDOWN_SIGNALS) process.on(signal, () => void shutdown(signal));

await Promise.all([api.start(), vite.start()]);
if (!shuttingDown) watcher = startSourceWatcher({
  repoRoot: config.repoRoot,
  dirs: WATCHED_DIRS,
  extensions: WATCHED_EXTENSIONS,
  log,
  onChange: () => void api.restartForEdit()
});
