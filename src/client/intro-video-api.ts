import type { IntroVideoResult, IntroVideoStatus, StagedIntroVideo } from "../shared/types";
import { api, jsonInit } from "./api-client";

const BASE = "/api/discussions/intro-video";

/** Thrown instead of ApiError(0) when the user pressed Cancel. */
export class IntroVideoCancelledError extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "IntroVideoCancelledError";
  }
}

/** Preserves the server's message when there is one, so the UI can show it verbatim. */
function describe(error: unknown, fallback: string, signal?: AbortSignal): Error {
  if (signal?.aborted) return new IntroVideoCancelledError();
  return error instanceof Error ? error : new Error(fallback);
}

export async function fetchIntroVideoStatus(): Promise<IntroVideoStatus> {
  try {
    return await api<IntroVideoStatus>(`${BASE}/status`, { cache: "no-store" });
  } catch (error) {
    throw describe(error, "The video setup status could not be loaded.");
  }
}

export async function fetchStagedIntroVideo(courseId: string): Promise<StagedIntroVideo | null> {
  const params = new URLSearchParams({ courseId });
  try {
    const response = await api<{ capture: StagedIntroVideo | null }>(`${BASE}/capture?${params}`, { cache: "no-store" });
    return response.capture;
  } catch (error) {
    throw describe(error, "The captured video could not be checked.");
  }
}

export async function discardStagedIntroVideo(courseId: string): Promise<void> {
  const params = new URLSearchParams({ courseId });
  try {
    await api<void>(`${BASE}/capture?${params}`, { method: "DELETE" });
  } catch (error) {
    throw describe(error, "The captured video could not be discarded.");
  }
}

export async function processUploadedVideo(file: File, signal: AbortSignal): Promise<IntroVideoResult> {
  const body = new FormData();
  body.append("video", file);
  try {
    return await api<IntroVideoResult>(BASE, { method: "POST", body, signal });
  } catch (error) {
    throw describe(error, "The video could not be processed.", signal);
  }
}

export async function processStagedVideo(courseId: string, signal: AbortSignal): Promise<IntroVideoResult> {
  try {
    return await api<IntroVideoResult>(`${BASE}/capture/process`, { ...jsonInit("POST", { courseId }), signal });
  } catch (error) {
    throw describe(error, "The captured video could not be processed.", signal);
  }
}
