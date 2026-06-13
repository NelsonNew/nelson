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
