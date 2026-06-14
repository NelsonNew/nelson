import { useCallback, useEffect, useState } from "react";
import { generate, getLatestBrief, getUsage } from "./api";
import type { Brief, LastError, UsageResponse } from "./types";
import { BriefView } from "./components/BriefView";
import { ReadinessGauge } from "./components/ReadinessGauge";
import { CreditGauge } from "./components/CreditGauge";
import { ErrorBanner, RetryButton } from "./components/ErrorBanner";

const dateFmt = new Intl.DateTimeFormat("de-DE", {
  weekday: "long",
  day: "2-digit",
  month: "long",
});

export default function App() {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [lastError, setLastError] = useState<LastError>(null);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  // Pure reads — render persisted data only (principle 2).
  const refresh = useCallback(async () => {
    try {
      const [b, u] = await Promise.all([getLatestBrief(), getUsage()]);
      setBrief(b.brief);
      setLastError(b.lastError);
      setUsage(u);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The one model-touching action: trigger a run, then re-read persisted state.
  const run = useCallback(
    async (opts: { date?: string; force?: boolean } = {}) => {
      setGenerating(true);
      try {
        await generate(opts);
      } catch {
        // generate() failures still record state server-side; refresh surfaces
        // the resulting lastError banner.
      } finally {
        await refresh();
        setGenerating(false);
      }
    },
    [refresh],
  );

  return (
    <div className="app">
      <header className="app-header">
        <h1>open-coach</h1>
        <span className="date">{dateFmt.format(new Date())}</span>
      </header>

      {loadError !== null && (
        <div className="banner banner-error" role="alert">
          <div>
            <strong>Server nicht erreichbar</strong>
            <div className="banner-msg">{loadError}</div>
          </div>
          <RetryButton onClick={() => void refresh()} busy={loading} />
        </div>
      )}

      {usage !== null && (brief !== null || lastError !== null) && (
        <div className="gauges">
          {brief !== null && (
            <ReadinessGauge
              score={brief.readiness.score}
              level={brief.readiness.level}
            />
          )}
          <CreditGauge usage={usage} />
        </div>
      )}

      {lastError !== null && (
        <ErrorBanner
          error={lastError}
          busy={generating}
          onRetry={() => void run({ date: lastError.date })}
        />
      )}

      {loading ? (
        <p className="muted">Lade…</p>
      ) : brief !== null ? (
        <BriefView brief={brief} />
      ) : (
        <div className="empty">
          <p>Noch kein Brief.</p>
          <button
            className="primary"
            onClick={() => void run()}
            disabled={generating}
          >
            {generating ? "Erstelle…" : "Brief erstellen"}
          </button>
        </div>
      )}
    </div>
  );
}
