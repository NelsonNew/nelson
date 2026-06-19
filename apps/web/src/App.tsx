import { useCallback, useEffect, useState } from "react";
import { generate, getDeepDives, getLatestBrief, getUsage } from "./api";
import type { Brief, LastError, UsageResponse } from "./types";
import { BriefView, type DeepDiveMap } from "./components/BriefView";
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
  const [deepDives, setDeepDives] = useState<DeepDiveMap>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  // Pure reads — render persisted data only (principle 2). The deep-dive list is
  // also a pure read (already-generated, cached prose); generation is the
  // separate, deliberate POST inside BriefView.
  const refresh = useCallback(async () => {
    try {
      const [b, u] = await Promise.all([getLatestBrief(), getUsage()]);
      setBrief(b.brief);
      setLastError(b.lastError);
      setUsage(u);
      setLoadError(null);
      if (b.brief) {
        const dd = await getDeepDives(b.brief.date);
        const map: DeepDiveMap = {};
        for (const d of dd.sections) map[d.section] = d;
        setDeepDives(map);
      } else {
        setDeepDives({});
      }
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
        <div className="brand">
          <span className="status-dot" aria-hidden="true" />
          <h1 className="wordmark">
            nelson
            <span className="cursor" aria-hidden="true">
              ▮
            </span>
          </h1>
        </div>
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
        <div className="standby">
          <div className="standby-mark" aria-hidden="true">
            ▮
          </div>
          <p className="muted">Lade…</p>
        </div>
      ) : brief !== null ? (
        <BriefView brief={brief} deepDives={deepDives} onGenerated={() => void refresh()} />
      ) : (
        <div className="empty">
          <div className="standby-mark" aria-hidden="true">
            ▮
          </div>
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
