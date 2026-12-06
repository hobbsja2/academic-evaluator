import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  SUPERVISOR_RESTART_API_PATH,
  SUPERVISOR_STATUS_PATH,
  type SupervisorStatus
} from "../../src/shared/service-contract.js";
import {
  CONTROL_BODY_LIMIT_BYTES,
  CONTROL_REQUEST_TIMEOUT_MS,
  MANUAL_RESTART_COOLDOWN_MS
} from "./supervisor-config.js";
import { errorCodeOf, type SupervisorLog } from "./supervisor-log.js";

const LOOPBACK_HOST = "127.0.0.1";
const MS_PER_SECOND = 1000;
const ALLOWED_FETCH_SITES: ReadonlySet<string> = new Set(["same-origin", "none"]);

export interface ControlServerOptions {
  port: number;
  /** Port of the Vite UI; only its origins may call the endpoint. */
  uiPort: number;
  log: SupervisorLog;
  getStatus: () => SupervisorStatus;
  restartApi: () => Promise<SupervisorStatus>;
  isShuttingDown: () => boolean;
}

interface Rejection {
  status: number;
  reason: string;
  headers?: Record<string, string>;
}

interface ControlContext {
  options: ControlServerOptions;
  allowedHosts: ReadonlySet<string>;
  allowedOrigins: ReadonlySet<string>;
  lastRestartAt: number | null;
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    ...headers,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(payload);
}

function reject(context: ControlContext, response: ServerResponse, rejection: Rejection): void {
  context.options.log.write("info", "supervisor_request_rejected", { reason: rejection.reason, status: rejection.status });
  sendJson(response, rejection.status, { error: rejection.reason }, rejection.headers);
}

function headerValue(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value.join(",") : value;
}

/** Host, Origin and Sec-Fetch-Site checks (DNS rebinding and cross-site protection). */
function checkCaller(context: ControlContext, request: IncomingMessage): Rejection | null {
  const host = (headerValue(request, "host") ?? "").toLowerCase();
  if (!context.allowedHosts.has(host)) return { status: 403, reason: "host not allowed" };
  const origin = headerValue(request, "origin");
  if (origin !== undefined && !context.allowedOrigins.has(origin)) return { status: 403, reason: "origin not allowed" };
  const fetchSite = headerValue(request, "sec-fetch-site");
  if (fetchSite !== undefined && !ALLOWED_FETCH_SITES.has(fetchSite)) return { status: 403, reason: "cross-site request" };
  return null;
}

/** Reads and discards the body; false once it exceeds the limit. */
async function drainBody(request: IncomingMessage, limitBytes: number): Promise<boolean> {
  let total = 0;
  for await (const chunk of request) {
    total += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
    if (total > limitBytes) return false;
  }
  return true;
}

function cooldownRejection(context: ControlContext): Rejection | null {
  const { lastRestartAt } = context;
  if (lastRestartAt === null) return null;
  const remainingMs = MANUAL_RESTART_COOLDOWN_MS - (Date.now() - lastRestartAt);
  if (remainingMs <= 0) return null;
  const retryAfter = String(Math.ceil(remainingMs / MS_PER_SECOND));
  return { status: 429, reason: "restart requested too recently", headers: { "Retry-After": retryAfter } };
}

async function checkRestartRequest(context: ControlContext, request: IncomingMessage): Promise<Rejection | null> {
  if (request.method !== "POST") return { status: 405, reason: "method not allowed", headers: { Allow: "POST" } };
  if (headerValue(request, "origin") === undefined) return { status: 403, reason: "origin required" };
  const mediaType = (headerValue(request, "content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return { status: 415, reason: "content type must be application/json" };
  if (!(await drainBody(request, CONTROL_BODY_LIMIT_BYTES))) {
    return { status: 413, reason: "body too large", headers: { Connection: "close" } };
  }
  if (context.options.isShuttingDown()) return { status: 503, reason: "supervisor is shutting down" };
  return cooldownRejection(context);
}

async function handleRestart(context: ControlContext, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const rejection = await checkRestartRequest(context, request);
  if (rejection !== null) {
    reject(context, response, rejection);
    return;
  }
  context.lastRestartAt = Date.now();
  context.options.log.write("info", "supervisor_restart_requested", { child: "api" });
  try {
    sendJson(response, 200, await context.options.restartApi());
  } catch (error) {
    context.options.log.write("error", "supervisor_restart_failed", { errorCode: errorCodeOf(error) });
    sendJson(response, 500, { error: "restart failed" });
  }
}

async function handleRequest(context: ControlContext, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const callerRejection = checkCaller(context, request);
  if (callerRejection !== null) {
    reject(context, response, callerRejection);
    return;
  }
  const path = (request.url ?? "").split("?")[0];
  if (path === SUPERVISOR_RESTART_API_PATH) {
    await handleRestart(context, request, response);
  } else if (path !== SUPERVISOR_STATUS_PATH) {
    reject(context, response, { status: 404, reason: "not found" });
  } else if (request.method !== "GET") {
    reject(context, response, { status: 405, reason: "method not allowed", headers: { Allow: "GET" } });
  } else {
    sendJson(response, 200, context.options.getStatus());
  }
}

/**
 * Starts the loopback control endpoint (GET status, POST restart-api). It sends no
 * Access-Control-* headers, so browsers block every cross-origin use.
 */
export function startControlServer(options: ControlServerOptions): Promise<Server> {
  const context: ControlContext = {
    options,
    allowedHosts: new Set([`${LOOPBACK_HOST}:${options.port}`, `localhost:${options.port}`]),
    allowedOrigins: new Set([`http://localhost:${options.uiPort}`, `http://${LOOPBACK_HOST}:${options.uiPort}`]),
    lastRestartAt: null
  };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    handleRequest(context, request, response).catch((error: unknown) => {
      options.log.write("error", "supervisor_request_failed", { errorCode: errorCodeOf(error) });
      if (!response.headersSent) sendJson(response, 500, { error: "request failed" });
      else response.destroy();
    });
  });
  server.requestTimeout = CONTROL_REQUEST_TIMEOUT_MS;
  server.headersTimeout = CONTROL_REQUEST_TIMEOUT_MS;
  return new Promise<Server>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(options.port, LOOPBACK_HOST, () => {
      server.off("error", rejectPromise);
      resolvePromise(server);
    });
  });
}
