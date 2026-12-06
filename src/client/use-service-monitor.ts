import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { LastExit, ServiceState, SupervisorStatus } from "../shared/service-contract";
import { SupervisorRequestError, serviceControl } from "./service-status";
import { getApiOutageSnapshot, reportApiReachable, subscribeApiOutage } from "./service-store";

export type BannerView = "hidden" | "restarting" | "reconnected" | "gave-up" | "unreachable";

export interface ServiceMonitor {
  view: BannerView;
  lastExit: LastExit | null;
  restartBusy: boolean;
  restartError: string | null;
  restart: () => Promise<void>;
}

const HEALTHY_POLL_MS = 15_000;
const RESTARTING_POLL_MS = 2_000;
const RECONNECTED_VISIBLE_MS = 5_000;
const DOWN_VIEWS: readonly BannerView[] = ["restarting", "gave-up", "unreachable"];

/** Pure banner rule: the previous view, the latest status (null when the request failed) and the outage flag. */
export function deriveView(previous: BannerView, status: SupervisorStatus | null, statusFailed: boolean, outage: boolean): BannerView {
  // No supervisor answered. Without an API outage it is simply absent (npm start), so stay quiet.
  if (statusFailed || status === null) return outage ? "unreachable" : "hidden";
  const state: ServiceState = status.api.state;
  switch (state) {
    case "gave-up":
    case "stopped":
      return "gave-up";
    case "starting":
    case "restarting":
      return "restarting";
    case "running":
      return runningView(previous, outage);
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

/** The API is running: confirm the recovery when it was down (or an outage was reported), else stay hidden. */
function runningView(previous: BannerView, outage: boolean): BannerView {
  return DOWN_VIEWS.includes(previous) || outage || previous === "reconnected" ? "reconnected" : "hidden";
}

function restartErrorText(error: unknown): string {
  if (!(error instanceof SupervisorRequestError)) return "The restart control is not responding. Restart the dev server (npm run dev).";
  switch (error.kind) {
    case "rate-limited":
      return "A restart was requested a moment ago. Wait a few seconds, then try again.";
    case "unreachable":
      return "The restart control is not responding. Restart the dev server (npm run dev).";
    case "refused":
      return `The restart request was refused (status ${error.status}). Restart the dev server (npm run dev).`;
    case "failed":
      return `The restart did not complete (status ${error.status}). Try again, or restart the dev server (npm run dev).`;
    default: {
      const unhandled: never = error.kind;
      return unhandled;
    }
  }
}

interface StatusPoller {
  checkNow: () => void;
  /** Replaces any pending timer with one that suits the given view. */
  scheduleFor: (view: BannerView) => void;
  stop: () => void;
}

/** setTimeout chain with no overlap: 2 s while restarting, 15 s otherwise, nothing while the page is hidden. */
function createStatusPoller(apply: (status: SupervisorStatus | null) => BannerView): StatusPoller {
  let timer: number | undefined;
  let inFlight = false;
  let requested = false;
  let stopped = false;
  const scheduleFor = (view: BannerView): void => {
    window.clearTimeout(timer);
    timer = undefined;
    if (stopped || document.visibilityState !== "visible") return;
    timer = window.setTimeout(() => void check(), view === "restarting" ? RESTARTING_POLL_MS : HEALTHY_POLL_MS);
  };
  const check = async (): Promise<void> => {
    if (stopped) return;
    if (inFlight) { requested = true; return; }
    inFlight = true;
    window.clearTimeout(timer);
    let status: SupervisorStatus | null;
    try {
      status = await serviceControl.getStatus();
    } catch {
      status = null;
    }
    inFlight = false;
    if (stopped) return;
    const view = apply(status);
    if (requested) { requested = false; void check(); return; }
    scheduleFor(view);
  };
  // Deferred, so React StrictMode's mount, unmount, mount sends one request, not two.
  timer = window.setTimeout(() => void check(), 0);
  return {
    checkNow: () => void check(),
    scheduleFor,
    stop: () => { stopped = true; window.clearTimeout(timer); }
  };
}

/** Owns the poller for the component's lifetime; visibility changes and new outage reports trigger a check. */
function usePollingLifecycle(apply: (status: SupervisorStatus | null) => BannerView, sequence: number): RefObject<StatusPoller | null> {
  const pollerRef = useRef<StatusPoller | null>(null);
  const seenSequence = useRef(sequence);
  useEffect(() => {
    const poller = createStatusPoller(apply);
    pollerRef.current = poller;
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") poller.checkNow();
      else poller.scheduleFor("hidden");
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
      pollerRef.current = null;
    };
  }, [apply]);
  useEffect(() => {
    if (sequence === seenSequence.current) return;
    seenSequence.current = sequence;
    pollerRef.current?.checkNow();
  }, [sequence]);
  return pollerRef;
}

/** Watches the dev supervisor and drives the service banner. */
export function useServiceMonitor(): ServiceMonitor {
  const { sequence } = useSyncExternalStore(subscribeApiOutage, getApiOutageSnapshot);
  const [view, setView] = useState<BannerView>("hidden");
  const [lastExit, setLastExit] = useState<LastExit | null>(null);
  const [restartBusy, setRestartBusy] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const viewRef = useRef<BannerView>("hidden");
  const show = useCallback((next: BannerView): void => {
    viewRef.current = next;
    setView(next);
  }, []);
  const apply = useCallback((status: SupervisorStatus | null): BannerView => {
    const next = deriveView(viewRef.current, status, status === null, getApiOutageSnapshot().outage);
    if (status !== null) setLastExit(status.api.lastExit);
    if (next === "reconnected") reportApiReachable();
    if (next !== "gave-up") setRestartError(null);
    show(next);
    return next;
  }, [show]);
  const pollerRef = usePollingLifecycle(apply, sequence);
  useEffect(() => {
    if (view !== "reconnected") return undefined;
    const timer = window.setTimeout(() => show("hidden"), RECONNECTED_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [view, show]);
  const restart = useCallback(async (): Promise<void> => {
    setRestartBusy(true);
    setRestartError(null);
    try {
      const status = await serviceControl.restartApi();
      setLastExit(status.api.lastExit);
      show("restarting");
      pollerRef.current?.scheduleFor("restarting");
    } catch (error) {
      setRestartError(restartErrorText(error));
    } finally {
      setRestartBusy(false);
    }
  }, [show, pollerRef]);
  return { view, lastExit, restartBusy, restartError, restart };
}
