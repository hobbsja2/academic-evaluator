import { reportApiReachable, reportApiUnreachable } from "./service-store";

// Measured on Vite 8.2.1 (.agents/tasks/api-supervisor/verification.md): when the API refuses
// or resets the connection, the dev proxy answers 502 with Content-Type text/plain and an empty
// body. The API's own 502s carry a JSON { error } body, so they never match.
const PROXY_REFUSAL_STATUS = 502;
const DATABASE_UNAVAILABLE_TEXT =
  "This feature needs a configured database or local service. You can continue with non-persisted workflows.";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** The request never reached the API: it is down, restarting, or the dev server is gone. */
export class ServiceUnavailableError extends ApiError {
  constructor() {
    super(0, "The local service is not responding.");
    this.name = "ServiceUnavailableError";
  }
}

/** True for the dev proxy's own answer to a refused or reset API connection. */
export function isProxyRefusal(status: number, contentType: string | null, body: string): boolean {
  const isJson = (contentType ?? "").toLowerCase().includes("json");
  return status === PROXY_REFUSAL_STATUS && !isJson && body === "";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function serverMessage(text: string): string | null {
  const body = parseJson(text);
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  return typeof body.error === "string" && body.error !== "" ? body.error : null;
}

async function failedResponseError(response: Response): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  if (isProxyRefusal(response.status, response.headers.get("Content-Type"), text)) {
    reportApiUnreachable();
    return new ServiceUnavailableError();
  }
  reportApiReachable();
  const fallback = response.status === 503 ? DATABASE_UNAVAILABLE_TEXT : `Request failed (${response.status})`;
  return new ApiError(response.status, serverMessage(text) ?? fallback);
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    if (init?.signal?.aborted) throw new ApiError(0, "The request was cancelled.");
    reportApiUnreachable();
    throw new ServiceUnavailableError();
  }
  if (!response.ok) throw await failedResponseError(response);
  reportApiReachable();
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
