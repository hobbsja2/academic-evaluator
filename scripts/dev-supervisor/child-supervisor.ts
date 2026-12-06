import { spawn, type ChildProcess } from "node:child_process";
import type { ChildStatus, LastExit, ServiceState } from "../../src/shared/service-contract.js";
import { describeExit, type ExitDescription } from "./exit-codes.js";
import { isPortFree, killProcessTree, waitForExit, waitForPort } from "./process-tools.js";
import {
  CRASH_LIMIT,
  CRASH_WINDOW_MS,
  READY_TIMEOUT_MS,
  RESTART_DELAY_MS,
  STOP_TIMEOUT_MS
} from "./supervisor-config.js";
import { errorCodeOf, type SupervisorLog } from "./supervisor-log.js";

const MS_PER_SECOND = 1000;

export interface ChildSpec {
  /** "api" or "vite"; used in every log line. */
  name: string;
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Address the child listens on: used for the port pre-flight and the readiness probe. */
  host: string;
  port: number;
  /** Log event for an exit, for example "backend_child_exited". */
  exitEvent: string;
  /** What the user should do when the port is taken by another program. */
  portInUseHint: string;
  /**
   * When the child is still not listening after READY_TIMEOUT_MS: stop it and give up, so the
   * UI offers Restart service. When false it stays "starting".
   */
  giveUpWhenNotReady: boolean;
}

const NOT_READY_SECONDS = READY_TIMEOUT_MS / MS_PER_SECOND;

/**
 * Runs one child process and keeps it running: restarts after unexpected exits
 * with crash-loop protection, restarts on request, and stops it at shutdown.
 * Every operation that stops or starts the child runs through one promise chain.
 */
export class ChildSupervisor {
  private state: ServiceState = "stopped";
  private child: ChildProcess | null = null;
  private startedAt: number | null = null;
  private restartCount = 0;
  private crashTimes: number[] = [];
  private lastExit: LastExit | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private readyProbe: AbortController | null = null;
  private expectedExit = false;
  /** Set when a stop timed out, so the spawn that stop was clearing the way for runs once the child exits. */
  private respawnAfterExit = false;
  /** Set while the supervisor stops a child that never started listening; its exit then means gave-up. */
  private notReadyStop = false;
  private shuttingDown = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly spec: ChildSpec, private readonly log: SupervisorLog) {}

  /** Starts the child for the first time. */
  start(): Promise<void> {
    return this.enqueue(() => this.spawnChild());
  }

  /** Restart after a source edit. Leaves restartCount alone unless the child had given up. */
  restartForEdit(): Promise<void> {
    return this.enqueue(async () => {
      if (this.shuttingDown) return;
      if (this.state === "gave-up") this.resetCrashHistory();
      this.clearRestartTimer();
      await this.stopCurrent();
      await this.spawnChild();
    });
  }

  /** Restart requested by the user (control endpoint). Resets crash-loop protection. */
  restartManual(): Promise<ChildStatus> {
    return this.enqueue(async () => {
      if (this.shuttingDown) return this.status();
      this.resetCrashHistory();
      this.clearRestartTimer();
      await this.stopCurrent();
      await this.spawnChild();
      return this.status();
    });
  }

  /**
   * Shutdown: no more restarts. Waits graceMs for the child to exit by itself
   * (it received the console Ctrl+C too), then tree-kills it and awaits the exit.
   */
  stop(graceMs: number): Promise<void> {
    this.shuttingDown = true;
    this.clearRestartTimer();
    return this.enqueue(async () => {
      const child = this.child;
      if (child !== null && !(await waitForExit(child, graceMs))) {
        killProcessTree(child);
        await waitForExit(child, STOP_TIMEOUT_MS);
      }
      this.state = "stopped";
    });
  }

  status(): ChildStatus {
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      uptimeSeconds: this.uptimeSeconds(),
      restartCount: this.restartCount,
      lastExit: this.lastExit
    };
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, (error: unknown) => {
      this.log.write("error", "dev_child_operation_failed", { child: this.spec.name, errorCode: errorCodeOf(error) });
    });
    return result;
  }

  private resetCrashHistory(): void {
    this.crashTimes = [];
    this.restartCount = 0;
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  /** Stops the current child (if any) as an expected exit and waits for it to be gone. */
  private async stopCurrent(): Promise<void> {
    const child = this.child;
    if (child === null) return;
    this.expectedExit = true;
    this.readyProbe?.abort();
    killProcessTree(child);
    if (!(await waitForExit(child, STOP_TIMEOUT_MS))) {
      this.respawnAfterExit = true;
      this.log.write("error", "dev_child_stop_timeout", { child: this.spec.name, pid: child.pid ?? null });
    }
  }

  private async spawnChild(): Promise<void> {
    if (this.shuttingDown || this.child !== null) return;
    const { host, port } = this.spec;
    if (!(await isPortFree(host, port))) {
      this.handlePortInUse();
      return;
    }
    const child = spawn(this.spec.command, [...this.spec.args], {
      cwd: this.spec.cwd, env: this.spec.env, stdio: "inherit", shell: false, windowsHide: true
    });
    this.child = child;
    this.state = "starting";
    this.startedAt = Date.now();
    this.expectedExit = false;
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => this.handleExit(child, describeExit(code, signal), signal));
    child.once("error", (error: Error) => this.handleSpawnError(child, error));
    if (child.pid === undefined) return;
    this.log.write("info", "dev_child_started", { child: this.spec.name, pid: child.pid, port });
    this.probeReadiness(child);
  }

  private probeReadiness(child: ChildProcess): void {
    const probe = new AbortController();
    this.readyProbe = probe;
    const startedAt = Date.now();
    void waitForPort(this.spec.host, this.spec.port, probe.signal, READY_TIMEOUT_MS).then((ready: boolean) => {
      if (probe.signal.aborted || child !== this.child) return;
      const details = { child: this.spec.name, pid: child.pid ?? null };
      if (!ready) {
        this.log.write("error", "dev_child_not_ready", { ...details, timeoutMs: READY_TIMEOUT_MS });
        if (this.spec.giveUpWhenNotReady) void this.enqueue(() => this.stopNotReady(child));
        return;
      }
      this.state = "running";
      this.log.write("info", "dev_child_ready", { ...details, startupMs: Date.now() - startedAt });
    });
  }

  private notReadyMeaning(): string {
    const { host, port } = this.spec;
    return `did not start listening within ${NOT_READY_SECONDS} s (${host}:${port} accepted no connection)`;
  }

  /** The child never listened: give up (no automatic restart) and stop it, so the UI offers Restart service. */
  private async stopNotReady(child: ChildProcess): Promise<void> {
    if (child !== this.child || this.shuttingDown || this.state !== "starting") return;
    this.notReadyStop = true;
    this.expectedExit = true;
    this.state = "gave-up";
    this.log.write("error", "dev_child_gave_up", {
      child: this.spec.name, pid: child.pid ?? null, reason: "not_ready", meaning: this.notReadyMeaning()
    });
    killProcessTree(child);
    if (!(await waitForExit(child, STOP_TIMEOUT_MS))) {
      this.log.write("error", "dev_child_stop_timeout", { child: this.spec.name, pid: child.pid ?? null });
    }
  }

  private handleExit(child: ChildProcess, exit: ExitDescription, signal: NodeJS.Signals | null): void {
    if (child !== this.child) return;
    const notReady = this.notReadyStop;
    const respawn = this.respawnAfterExit;
    this.notReadyStop = false;
    this.respawnAfterExit = false;
    const { expected, meaning } = this.exitOutcome(notReady, exit);
    const uptimeSeconds = this.uptimeSeconds();
    this.readyProbe?.abort();
    this.child = null;
    this.startedAt = null;
    this.lastExit = { code: exit.code, codeHex: exit.codeHex, meaning, at: new Date().toISOString(), expected };
    this.log.write(expected ? "info" : "error", this.spec.exitEvent, {
      child: this.spec.name, code: exit.code, codeHex: exit.codeHex, meaning, signal, uptimeSeconds, pid: child.pid ?? null, expected
    });
    this.applyExitTransition(notReady, expected, respawn);
  }

  /** Whether the exit was the supervisor's (or shutdown's) doing, and the meaning to report. */
  private exitOutcome(notReady: boolean, exit: ExitDescription): { expected: boolean; meaning: string } {
    // A not-ready stop is the supervisor's doing, but the user needs to see why, so it is not "expected".
    const expected = !notReady && (this.expectedExit || this.shuttingDown);
    const meaning = notReady ? this.notReadyMeaning() : exit.meaning;
    return { expected, meaning };
  }

  /** The state change after an exit: stopped at shutdown, gave-up after a not-ready stop, else restart rules. */
  private applyExitTransition(notReady: boolean, expected: boolean, respawn: boolean): void {
    if (this.shuttingDown) this.state = "stopped";
    else if (notReady) this.state = "gave-up";
    else if (!expected) this.recordUnexpectedExit();
    else if (respawn) this.respawnLateExit();
  }

  private uptimeSeconds(): number | null {
    return this.startedAt === null ? null : Math.round((Date.now() - this.startedAt) / MS_PER_SECOND);
  }

  /** A child outlived its stop timeout and has now exited: start the replacement the stop was for. */
  private respawnLateExit(): void {
    this.expectedExit = false;
    this.state = "restarting";
    this.log.write("info", "dev_child_late_exit_respawn", { child: this.spec.name });
    void this.enqueue(() => this.spawnChild());
  }

  private handleSpawnError(child: ChildProcess, error: Error): void {
    this.log.write("error", "dev_child_spawn_error", { child: this.spec.name, errorCode: errorCodeOf(error) });
    // With a pid the process exists, and its "exit" event reports the stop.
    if (child.pid !== undefined) return;
    this.handleExit(child, { code: null, codeHex: null, meaning: "did not start (the process could not be spawned)" }, null);
  }

  private handlePortInUse(): void {
    const { name, host, port } = this.spec;
    const meaning = `port in use (${host}:${port} is used by another program)`;
    this.log.write("error", "dev_port_in_use", { child: name, port, hint: this.spec.portInUseHint });
    this.lastExit = { code: null, codeHex: null, meaning, at: new Date().toISOString(), expected: false };
    this.log.write("error", this.spec.exitEvent, {
      child: name, code: null, codeHex: null, meaning, signal: null, uptimeSeconds: null, pid: null, expected: false
    });
    this.recordUnexpectedExit();
  }

  private recordUnexpectedExit(): void {
    const now = Date.now();
    this.crashTimes = [...this.crashTimes.filter((time: number) => now - time < CRASH_WINDOW_MS), now];
    if (this.crashTimes.length >= CRASH_LIMIT) {
      this.state = "gave-up";
      this.log.write("error", "dev_child_gave_up", {
        child: this.spec.name, exits: this.crashTimes.length, windowSeconds: CRASH_WINDOW_MS / MS_PER_SECOND
      });
      return;
    }
    this.restartCount += 1;
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    this.state = "restarting";
    this.log.write("info", "dev_child_restart_scheduled", {
      child: this.spec.name, delayMs: RESTART_DELAY_MS, restartCount: this.restartCount
    });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.enqueue(() => this.spawnChild());
    }, RESTART_DELAY_MS);
  }
}
