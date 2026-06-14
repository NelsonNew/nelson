import type { LastError } from "../types";

export function RetryButton({
  onClick,
  busy,
}: {
  onClick: () => void;
  busy: boolean;
}) {
  return (
    <button className="retry" onClick={onClick} disabled={busy}>
      {busy ? "Läuft…" : "Erneut versuchen"}
    </button>
  );
}

// Shown when state.lastError is set — a run failed and nothing was persisted
// (spec 02 §8). Retry triggers POST /generate for the failed date.
export function ErrorBanner({
  error,
  onRetry,
  busy,
}: {
  error: NonNullable<LastError>;
  onRetry: () => void;
  busy: boolean;
}) {
  return (
    <div className="banner banner-error" role="alert">
      <div>
        <strong>Letzter Lauf fehlgeschlagen ({error.date})</strong>
        <div className="banner-msg">{error.message}</div>
      </div>
      <RetryButton onClick={onRetry} busy={busy} />
    </div>
  );
}
