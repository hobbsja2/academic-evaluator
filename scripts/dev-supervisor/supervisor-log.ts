import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { LOG_ROTATE_BYTES } from "./supervisor-config.js";

export type SupervisorLogLevel = "info" | "error";

export type SupervisorLogDetails = Record<string, boolean | number | string | null>;

export interface SupervisorLog {
  /** Writes one JSON line to stdout (info) or stderr (error) and appends it to the log file. */
  write(level: SupervisorLogLevel, event: string, details?: SupervisorLogDetails): void;
}

/** A short, content-free identifier for an error, such as EADDRINUSE. */
export function errorCodeOf(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.name : "unknown";
}

function prepareLogFile(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file) && statSync(file).size > LOG_ROTATE_BYTES) renameSync(file, `${file}.1`);
}

/**
 * Creates the supervisor log. The folder is created if missing, and a file over
 * LOG_ROTATE_BYTES is renamed to "<file>.1" once, at startup.
 */
export function createSupervisorLog(file: string): SupervisorLog {
  prepareLogFile(file);
  let fileFailureReported = false;
  return {
    write(level: SupervisorLogLevel, event: string, details: SupervisorLogDetails = {}): void {
      const line = `${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...details })}\n`;
      (level === "error" ? process.stderr : process.stdout).write(line);
      try {
        appendFileSync(file, line, "utf8");
      } catch (error) {
        // The console line above was written; report a broken log file only once.
        if (fileFailureReported) return;
        fileFailureReported = true;
        const failure = { timestamp: new Date().toISOString(), level: "error", event: "supervisor_log_write_failed", errorCode: errorCodeOf(error) };
        process.stderr.write(`${JSON.stringify(failure)}\n`);
      }
    }
  };
}
