// Shared record of whether api() has seen the local API stop answering. api() writes it;
// the service banner reads it through useSyncExternalStore.

/** Immutable; a new object replaces it only when something changes. */
export interface ApiOutageSnapshot {
  readonly outage: boolean;
  /** Increases on every outage report, so each report can trigger one status check. */
  readonly sequence: number;
}

type OutageListener = () => void;

let snapshot: ApiOutageSnapshot = { outage: false, sequence: 0 };
const listeners: Set<OutageListener> = new Set();

function publish(next: ApiOutageSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

/** A request could not reach the API (network failure or the dev proxy's refusal). */
export function reportApiUnreachable(): void {
  publish({ outage: true, sequence: snapshot.sequence + 1 });
}

/** A response came from the API itself, so it is running. */
export function reportApiReachable(): void {
  if (!snapshot.outage) return;
  publish({ outage: false, sequence: snapshot.sequence });
}

export function subscribeApiOutage(listener: OutageListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getApiOutageSnapshot(): ApiOutageSnapshot {
  return snapshot;
}
