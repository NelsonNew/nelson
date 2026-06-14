import type { ReadinessLevel } from "../types";

const LEVEL_COLOR: Record<ReadinessLevel, string> = {
  green: "var(--green)",
  yellow: "var(--yellow)",
  red: "var(--red)",
};

const LEVEL_LABEL: Record<ReadinessLevel, string> = {
  green: "Grün — voll belastbar",
  yellow: "Gelb — moderieren",
  red: "Rot — herunterstufen",
};

export function ReadinessGauge({
  score,
  level,
}: {
  score: number;
  level: ReadinessLevel;
}) {
  const color = LEVEL_COLOR[level];
  return (
    <div className="gauge">
      <div className="gauge-label">Readiness</div>
      <div className="gauge-value" style={{ color }}>
        {score}
      </div>
      <div className="gauge-bar">
        <div
          className="gauge-fill"
          style={{ width: `${Math.max(0, Math.min(100, score))}%`, background: color }}
        />
      </div>
      <div className="gauge-sub">{LEVEL_LABEL[level]}</div>
    </div>
  );
}
