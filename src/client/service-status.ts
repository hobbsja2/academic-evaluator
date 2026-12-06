import {
  SUPERVISOR_RESTART_API_PATH, SUPERVISOR_STATUS_PATH,
  type ChildStatus, type LastExit, type ServiceState, type SupervisorStatus
} from "../shared/service-contract";
import { isProxyRefusal, jsonInit } from "./api-client";

/** The two operations the service banner needs from whatever runs the API. */
export interface ServiceControl {
  getStatus(): Promise<SupervisorStatus>;
  restartApi(): Promise<SupervisorStatus>;
}

export type SupervisorRequestKind = "unreachable" | "refused" | "rate-limited" | "failed";

const RATE_LIMITED_STATUS = 429;
const CLIENT_ERROR_MIN = 400;
const CLIENT_ERROR_MAX = 499;
const SERVICE_STATES: readonly ServiceState[] = ["starting", "running", "restarting", "gave-up", "stopped"];
const TIME_FORMAT: Intl.DateTimeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** A control request that did not return a valid status. status is 0 when nothing answered. */
export class SupervisorRequestError extends Error {
  constructor(public kind: SupervisorRequestKind, public status: number) {
    super(`Supervisor request ${kind} (status ${status})`);
    this.name = "SupervisorRequestError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isNumberOrNull = (value: unknown): boolean => value === null || typeof value === "number";
const isStringOrNull = (value: unknown): boolean => value === null || typeof value === "string";

function isLastExit(value: unknown): value is LastExit {
  return isRecord(value) && isNumberOrNull(value.code) && isStringOrNull(value.codeHex) &&
    typeof value.meaning === "string" && typeof value.at === "string" && typeof value.expected === "boolean";
}

function isChildStatus(value: unknown): value is ChildStatus {
  return isRecord(value) && SERVICE_STATES.some((state) => state === value.state) &&
    isNumberOrNull(value.pid) && isNumberOrNull(value.uptimeSeconds) && typeof value.restartCount === "number" &&
    (value.lastExit === null || isLastExit(value.lastExit));
}

export function isSupervisorStatus(value: unknown): value is SupervisorStatus {
  return isRecord(value) && isChildStatus(value.api) && isChildStatus(value.vite);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function failureKind(response: Response, text: string): SupervisorRequestKind {
  // Vite answers this way when the supervisor itself is not listening.
  if (isProxyRefusal(response.status, response.headers.get("Content-Type"), text)) return "unreachable";
  if (response.status === RATE_LIMITED_STATUS) return "rate-limited";
  if (response.status >= CLIENT_ERROR_MIN && response.status <= CLIENT_ERROR_MAX) return "refused";
  return "failed";
}

// Plain fetch, never api(): a failed heartbeat must not feed the API outage store.
async function requestStatus(path: string, init: RequestInit): Promise<SupervisorStatus> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, cache: "no-store" });
  } catch {
    throw new SupervisorRequestError("unreachable", 0);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) throw new SupervisorRequestError(failureKind(response, text), response.status);
  const body = parseJson(text);
  if (!isSupervisorStatus(body)) throw new SupervisorRequestError("failed", response.status);
  return body;
}

/** Talks to scripts/dev-supervisor.ts through the Vite proxy at /supervisor. */
export const httpServiceControl: ServiceControl = {
  getStatus: () => requestStatus(SUPERVISOR_STATUS_PATH, { method: "GET" }),
  restartApi: () => requestStatus(SUPERVISOR_RESTART_API_PATH, jsonInit("POST", {}))
};

// A desktop build replaces this with an object its preload bridge exposes (for example
// window.serviceControl from an Electron main process). The UI needs no other change.
export const serviceControl: ServiceControl = httpServiceControl;

/** Shown for exits the supervisor caused itself (edit or manual restart), whatever their exit code. */
const EXPECTED_EXIT_LABEL = "restarted by the supervisor";

/**
 * "native crash, 10:56 PM": the short label of LastExit.meaning plus the local time.
 * Expected exits read "restarted by the supervisor, 10:56 PM" instead, because taskkill /F
 * gives the supervisor's own restarts exit code 1, which would otherwise read "error stop".
 */
export function exitLabel(lastExit: LastExit): string {
  const separator = lastExit.meaning.indexOf(" (");
  const shortLabel = separator < 0 ? lastExit.meaning : lastExit.meaning.slice(0, separator);
  const label = lastExit.expected ? EXPECTED_EXIT_LABEL : shortLabel;
  const at = new Date(lastExit.at);
  return Number.isNaN(at.getTime()) ? label : `${label}, ${TIME_FORMAT.format(at)}`;
}
