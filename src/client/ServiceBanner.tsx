import type { JSX } from "react";
import { exitLabel } from "./service-status";
import { useServiceMonitor, type BannerView } from "./use-service-monitor";

interface BannerContent {
  kind: "info" | "success" | "error";
  role: "status" | "alert";
  text: string;
}

const BANNER_CONTENT: Readonly<Record<Exclude<BannerView, "hidden">, BannerContent>> = {
  restarting: { kind: "info", role: "status", text: "The local service stopped. Restarting it now…" },
  reconnected: { kind: "success", role: "status", text: "The local service is running again." },
  "gave-up": { kind: "error", role: "alert", text: "The local service stopped and could not restart on its own." },
  unreachable: { kind: "error", role: "alert", text: "The local service is not responding. Restart the dev server (npm run dev)." }
};

interface RestartControlProps {
  busy: boolean;
  error: string | null;
  onRestart: () => void;
}

function RestartControl({ busy, error, onRestart }: RestartControlProps): JSX.Element {
  return (
    <>
      <button type="button" className="secondary" disabled={busy} onClick={onRestart}>
        {busy ? "Restarting…" : "Restart service"}
      </button>
      {error && <small className="field-error" role="alert">{error}</small>}
    </>
  );
}

/** Top-of-page notice for an API outage. Hidden while the local service is healthy. */
export function ServiceBanner(): JSX.Element | null {
  const monitor = useServiceMonitor();
  if (monitor.view === "hidden") return null;
  const content = BANNER_CONTENT[monitor.view];
  return (
    <div className={`notice ${content.kind} service-banner`} role={content.role}>
      <span>{content.text}</span>
      {monitor.lastExit && <small>Last stop: {exitLabel(monitor.lastExit)}</small>}
      {monitor.view === "gave-up" && (
        <RestartControl busy={monitor.restartBusy} error={monitor.restartError} onRestart={() => void monitor.restart()} />
      )}
    </div>
  );
}
