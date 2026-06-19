-- Brief store schema — mirrors docs/specs/01-OUTPUT-SCHEMA.md §4 verbatim.
-- The zod BriefV1 schema is the source of truth; this SQL only mirrors it.
CREATE TABLE IF NOT EXISTS briefs (
  date TEXT PRIMARY KEY,                -- '2026-06-12'
  generated_at TEXT NOT NULL,
  engine TEXT NOT NULL,
  model TEXT,
  block_name TEXT, block_week INTEGER, block_phase TEXT,
  readiness_score REAL, readiness_level TEXT,
  workout_type TEXT NOT NULL,
  workout_title TEXT,
  hevy_routine_id TEXT,
  distance_km REAL,
  json TEXT NOT NULL                    -- full validated BriefV1 blob
);

CREATE TABLE IF NOT EXISTS metrics (    -- flattened time series for trends
  date TEXT NOT NULL,
  key TEXT NOT NULL,                    -- 'sleep_h','ans_charge','acute_cardio_load',
                                        -- 'readiness','deadlift_top_kg','week_km',...
  value REAL,
  PRIMARY KEY (date, key)
);

-- On-click deep-dives (spec 02 §"Deep-Dive engine"): a billed, persisted, cached
-- second tier on top of the cheap daily Brief. Supplementary — NOT part of the
-- Brief contract (spec 01). Cached per (date, section) so a repeat view of an
-- existing deep-dive costs nothing (the documented exception to principle #2).
CREATE TABLE IF NOT EXISTS deepdives (
  date TEXT NOT NULL, section TEXT NOT NULL, text TEXT NOT NULL,
  generated_at TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (date, section)
);
