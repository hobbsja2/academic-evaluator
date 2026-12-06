import { spawn, type ChildProcess } from "node:child_process";
import { connect, createServer } from "node:net";
import { minimalChildEnv } from "../../src/server/run-process.js";
import { READY_PROBE_INTERVAL_MS } from "./supervisor-config.js";

/** Upper bound on one readiness connection attempt (a refused loopback connect takes about 2 s on Windows). */
const CONNECT_ATTEMPT_TIMEOUT_MS = 3000;

export function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

/**
 * Kills the child and everything it started. On Windows that is taskkill /T /F
 * (exit code 1 for the child); elsewhere SIGTERM. Does nothing once the child exited.
 */
export function killProcessTree(child: ChildProcess): void {
  if (child.pid === undefined || !isRunning(child)) return;
  if (process.platform !== "win32") {
    child.kill("SIGTERM");
    return;
  }
  const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    shell: false, windowsHide: true, stdio: "ignore", env: minimalChildEnv()
  });
  killer.on("error", () => {
    child.kill("SIGKILL");
  });
}

/** Resolves true once the child has exited (or failed to spawn), false after timeoutMs. */
export function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (!isRunning(child)) return Promise.resolve(true);
  return new Promise<boolean>((resolvePromise) => {
    const finish = (exited: boolean): void => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onError);
      resolvePromise(exited);
    };
    const onExit = (): void => finish(true);
    const onError = (): void => {
      if (child.pid === undefined) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.on("exit", onExit);
    child.on("error", onError);
  });
}

/** Binds and closes a throwaway server; false when the address is taken or not bindable. */
export function isPortFree(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolvePromise) => {
    const probe = createServer();
    probe.once("error", () => resolvePromise(false));
    probe.listen({ host, port, exclusive: true }, () => {
      probe.close(() => resolvePromise(true));
    });
  });
}

function tryConnect(host: string, port: number, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolvePromise) => {
    const socket = connect({ host, port });
    const finish = (connected: boolean): void => {
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      resolvePromise(connected);
    };
    const onAbort = (): void => finish(false);
    signal.addEventListener("abort", onAbort, { once: true });
    socket.setTimeout(CONNECT_ATTEMPT_TIMEOUT_MS, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolvePromise();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Connects every READY_PROBE_INTERVAL_MS until the port accepts a connection.
 * Resolves false on abort or after timeoutMs.
 */
export async function waitForPort(host: string, port: number, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!signal.aborted && Date.now() < deadline) {
    if (await tryConnect(host, port, signal)) return !signal.aborted;
    await pause(READY_PROBE_INTERVAL_MS, signal);
  }
  return false;
}
