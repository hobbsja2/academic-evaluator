import { spawn, type ChildProcess } from "node:child_process";

const STDERR_TAIL_BYTES = 4096;
// The only parent variables a child process (ffmpeg, the Python transcriber, taskkill)
// receives. Secrets loaded from .env (API keys, DATABASE_URL, identity keys) never pass.
const CHILD_ENV_ALLOWLIST: readonly string[] = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP"];
const POSIX_CHILD_ENV_ALLOWLIST: readonly string[] = ["HOME", "TMPDIR", "LANG"];

export interface ProcessOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  maxStdoutBytes: number;
  /** How much of the end of stderr to keep (default 4 KB). */
  stderrTailBytes?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  stderrTail: string;
  timedOut: boolean;
  aborted: boolean;
}

export class ProcessOutputLimitError extends Error {
  constructor() {
    super("Process output exceeded its limit");
    this.name = "ProcessOutputLimitError";
  }
}

/**
 * Builds a fresh environment from the allowlist plus `extra`. process.env lookups are
 * case-insensitive on Windows, so "Path" is found as PATH and written back uppercase.
 */
export function minimalChildEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const names = process.platform === "win32" ? CHILD_ENV_ALLOWLIST : [...CHILD_ENV_ALLOWLIST, ...POSIX_CHILD_ENV_ALLOWLIST];
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

/**
 * Kills the whole process tree. On Windows the venv python.exe is a launcher
 * that starts a child interpreter, so killing only the parent would orphan it.
 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      shell: false, windowsHide: true, stdio: "ignore", env: minimalChildEnv()
    });
    killer.on("error", () => child.kill("SIGKILL"));
    return;
  }
  child.kill("SIGKILL");
}

interface RunState {
  stdout: Buffer[];
  stdoutBytes: number;
  stderrTail: Buffer;
  timedOut: boolean;
  aborted: boolean;
  overflowed: boolean;
}

function collectOutput(child: ChildProcess, state: RunState, options: ProcessOptions): void {
  const { maxStdoutBytes } = options;
  const tailBytes = options.stderrTailBytes ?? STDERR_TAIL_BYTES;
  child.stdout?.on("data", (chunk: Buffer) => {
    state.stdoutBytes += chunk.length;
    if (state.stdoutBytes > maxStdoutBytes) {
      state.overflowed = true;
      killTree(child);
      return;
    }
    state.stdout.push(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const joined = Buffer.concat([state.stderrTail, chunk]);
    state.stderrTail = joined.subarray(Math.max(0, joined.length - tailBytes));
  });
}

/**
 * Runs a command with an argument array and no shell. Resolves only after the
 * process has exited ("close"), so callers can safely delete its files next.
 */
export function runProcess(command: string, args: string[], options: ProcessOptions): Promise<ProcessResult> {
  return new Promise<ProcessResult>((resolvePromise, rejectPromise) => {
    if (options.signal?.aborted) {
      rejectPromise(abortError());
      return;
    }
    const child = spawn(command, args, {
      shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: options.env ?? minimalChildEnv()
    });
    const state: RunState = {
      stdout: [], stdoutBytes: 0, stderrTail: Buffer.alloc(0), timedOut: false, aborted: false, overflowed: false
    };
    const onAbort = (): void => { state.aborted = true; killTree(child); };
    const timer = setTimeout(() => { state.timedOut = true; killTree(child); }, options.timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    collectOutput(child, state, options);
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      rejectPromise(error);
    });
    child.on("close", (exitCode: number | null) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (state.aborted) rejectPromise(abortError());
      else if (state.overflowed) rejectPromise(new ProcessOutputLimitError());
      else resolvePromise({
        exitCode,
        stdout: Buffer.concat(state.stdout).toString("utf8"),
        stderrTail: state.stderrTail.toString("utf8"),
        timedOut: state.timedOut,
        aborted: false
      });
    });
  });
}
