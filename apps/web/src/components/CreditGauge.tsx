import type { UsageResponse } from "../types";

// USD formatted German (comma decimals), matching the coach's prose convention.
const usd = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "USD",
});

export function CreditGauge({ usage }: { usage: UsageResponse }) {
  const pct = Math.max(0, Math.min(100, Math.round(usage.fraction * 100)));
  const color = usage.credit_low ? "var(--red)" : "var(--accent)";
  return (
    <div className={`gauge${usage.credit_low ? " warn" : ""}`}>
      <div className="gauge-label">Guthaben (Schätzung)</div>
      <div className="gauge-value">{pct}%</div>
      <div className="gauge-bar">
        <div className="gauge-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
      <div className="gauge-sub">
        {usd.format(usage.usage.cost_usd)} / {usd.format(usage.budget_usd)}
        {usage.credit_low ? " · niedrig" : ""}
      </div>
    </div>
  );
}
