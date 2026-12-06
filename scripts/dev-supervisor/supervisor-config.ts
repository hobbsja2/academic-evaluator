import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";

/** Wait after an unexpected exit before the child is started again. */
export const RESTART_DELAY_MS = 1000;
/** This many unexpected exits inside CRASH_WINDOW_MS stops automatic restarts (gave-up). */
export const CRASH_LIMIT = 5;
export const CRASH_WINDOW_MS = 60_000;
/** One accepted POST /supervisor/restart-api per this interval. */
export const MANUAL_RESTART_COOLDOWN_MS = 5000;
/** How long shutdown waits for children that received the console Ctrl+C themselves. */
export const SHUTDOWN_GRACE_MS = 3000;
/** How long a tree-kill may take before the supervisor reports the child as stuck. */
export const STOP_TIMEOUT_MS = 10_000;
export const WATCH_DEBOUNCE_MS = 300;
/** Delay before a failed source watcher is created again. */
export const WATCH_RETRY_MS = 1000;
export const READY_PROBE_INTERVAL_MS = 250;
export const READY_TIMEOUT_MS = 60_000;
export const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
export const CONTROL_BODY_LIMIT_BYTES = 1024;
/** Request and header timeout of the control endpoint. */
export const CONTROL_REQUEST_TIMEOUT_MS = 5000;
/** Edits here restart the API child. Relative to the repository root. */
export const WATCHED_DIRS: readonly string[] = ["src/server", "src/shared"];
export const WATCHED_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", ".json"];

const MIN_PORT = 1024;
const MAX_PORT = 65535;
const DEFAULT_API_PORT = 8787;
const DEFAULT_SUPERVISOR_PORT = 8786;
const DEFAULT_UI_PORT = 5173;
const DEFAULT_LOG_FILE = "logs/dev-supervisor.log";
const ENV_NAMES: readonly string[] = ["PORT", "SUPERVISOR_PORT", "UI_PORT", "SUPERVISOR_LOG_FILE"];

const portSchema = z.coerce.number().int().min(MIN_PORT).max(MAX_PORT);
const envSchema = z.object({
  PORT: portSchema.default(DEFAULT_API_PORT),
  SUPERVISOR_PORT: portSchema.default(DEFAULT_SUPERVISOR_PORT),
  UI_PORT: portSchema.default(DEFAULT_UI_PORT),
  SUPERVISOR_LOG_FILE: z.string().trim().min(1).default(DEFAULT_LOG_FILE)
}).refine(
  (env) => new Set([env.PORT, env.SUPERVISOR_PORT, env.UI_PORT]).size === 3,
  { message: "PORT, SUPERVISOR_PORT and UI_PORT must all be different" }
);

export interface SupervisorConfig {
  repoRoot: string;
  apiPort: number;
  supervisorPort: number;
  uiPort: number;
  /** Absolute path of the supervisor log file. */
  logFile: string;
}

const repoRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));

/**
 * Reads the supervisor's own settings. Precedence: process.env, then the .env file
 * (or DOTENV_CONFIG_PATH), then the default. The file is parsed into a local object,
 * so its secrets never enter this process's environment or Vite's.
 */
export function loadSupervisorConfig(): SupervisorConfig {
  const envPath = resolve(repoRoot, process.env.DOTENV_CONFIG_PATH ?? ".env");
  const fileValues: Record<string, string | undefined> = {};
  loadDotenv({ path: envPath, processEnv: fileValues, quiet: true });
  const merged: Record<string, string | undefined> = {};
  for (const name of ENV_NAMES) merged[name] = process.env[name] ?? fileValues[name];
  const parsed = envSchema.parse(merged);
  const logFile = parsed.SUPERVISOR_LOG_FILE;
  return {
    repoRoot,
    apiPort: parsed.PORT,
    supervisorPort: parsed.SUPERVISOR_PORT,
    uiPort: parsed.UI_PORT,
    logFile: isAbsolute(logFile) ? logFile : resolve(repoRoot, logFile)
  };
}
