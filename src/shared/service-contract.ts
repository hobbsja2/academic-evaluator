// Contract between the dev supervisor (scripts/dev-supervisor.ts) and the client.
// The API never imports this file; only the supervisor and the UI do.

/** Lifecycle state of one supervised child process. */
export type ServiceState = "starting" | "running" | "restarting" | "gave-up" | "stopped";

/** How a supervised child last stopped. */
export interface LastExit {
  /** Exit code as Node reported it, or null when the child stopped by signal or never started. */
  code: number | null;
  /** The code as 8-digit uppercase unsigned hex ("0xC0000409"), or null when code is null. */
  codeHex: string | null;
  /**
   * "<short label> (<detail>)", for example "native crash (stack cookie fast-fail)".
   * The UI shows only the short label, the text before the first " (".
   */
  meaning: string;
  /** ISO 8601 time of the exit. */
  at: string;
  /**
   * True when the supervisor stopped the child itself (edit, manual restart or shutdown).
   * False for crashes, and for a child stopped because it never started listening.
   */
  expected: boolean;
}

export interface ChildStatus {
  state: ServiceState;
  pid: number | null;
  uptimeSeconds: number | null;
  /** Automatic restarts after unexpected exits since start or since the last manual restart. */
  restartCount: number;
  lastExit: LastExit | null;
}

export interface SupervisorStatus {
  api: ChildStatus;
  vite: ChildStatus;
}

/** GET: returns SupervisorStatus. */
export const SUPERVISOR_STATUS_PATH = "/supervisor/status";
/** POST with Content-Type application/json: restarts the API child and returns SupervisorStatus. */
export const SUPERVISOR_RESTART_API_PATH = "/supervisor/restart-api";
