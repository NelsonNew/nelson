import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brief } from "./briefSchema.js";
import { openDb, type DB } from "./db.js";
import { getBrief, listBriefDates } from "./queries.js";
import { BriefExistsError, briefExistsForDate, persistBrief } from "./persistBrief.js";

function strengthBrief(): Brief {
  return {
    schema_version: 1,
    date: "2026-06-12",
    generated_at: "2026-06-12T04:30:00.000Z",
    engine: "agent-sdk",
    model: "claude-sonnet-4-6",
    block: { name: "Strength Peak W2", week: 2, phase: "volume" },
    readiness: {
      score: 76,
      level: "green",
      flags: [],
      inputs: {
        sleep_h: 6.4,
        nightly_recharge: "OK",
        ans_charge: 7.2,
        acute_cardio_load: 45,
        acute_muscle_load: 30,
        kubios_readiness: null,
      },
    },
    workout: {
      type: "pull",
      title: "Pull W2 – Kreuzheben",
      rationale: "Kalibriert.",
      hevy_routine_id: "ABCD1234",
      skill_primers: [],
      mobility_required: [],
    },
    loads: [
      { lift: "deadlift", exercise_template_id: null, kg: 152.5, scheme: "4x4", rpe_target: 7.5 },
    ],
    run: null,
    nutrition_note: "",
    flags_for_user: [],
    tomorrow_preview: "",
    week_focus: "",
    progress_note: "",
  };
}

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-persist-"));
  db = openDb(join(dir, "coach.db"));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("persistBrief", () => {
  it("writes the .json, .md and the SQLite row", () => {
    const { jsonPath, mdPath } = persistBrief(strengthBrief(), { dir, db });
    expect(existsSync(jsonPath)).toBe(true);
    expect(existsSync(mdPath)).toBe(true);
    expect(jsonPath).toBe(join(dir, "briefs", "2026-06-12.json"));

    const onDisk = JSON.parse(readFileSync(jsonPath, "utf8")) as Brief;
    expect(onDisk.date).toBe("2026-06-12");
    expect(readFileSync(mdPath, "utf8")).toContain("# 🏋️ Pull W2 – Kreuzheben");
    expect(getBrief(db, "2026-06-12")?.workout.type).toBe("pull");
  });

  it("refuses a second brief for the same date without force (invariant 5)", () => {
    persistBrief(strengthBrief(), { dir, db });
    expect(briefExistsForDate("2026-06-12", { dir, db })).toBe(true);
    expect(() => persistBrief(strengthBrief(), { dir, db })).toThrow(BriefExistsError);
  });

  it("force archives the old pair and writes the new one", () => {
    persistBrief(strengthBrief(), { dir, db });

    const v2 = strengthBrief();
    v2.generated_at = "2026-06-12T09:00:00.000Z";
    v2.workout.title = "Pull W2 – überarbeitet";
    persistBrief(v2, { dir, db, force: true });

    // current pair reflects v2
    const current = JSON.parse(
      readFileSync(join(dir, "briefs", "2026-06-12.json"), "utf8"),
    ) as Brief;
    expect(current.workout.title).toBe("Pull W2 – überarbeitet");

    // old pair archived
    const archived = readdirSync(join(dir, "briefs", "_archive"));
    expect(archived.filter((f) => f.endsWith(".json"))).toHaveLength(1);
    expect(archived.filter((f) => f.endsWith(".md"))).toHaveLength(1);

    // still exactly one current row for the date
    expect(listBriefDates(db)).toEqual(["2026-06-12"]);
  });

  it("is idempotent under repeated force (one row, growing archive)", () => {
    persistBrief(strengthBrief(), { dir, db });
    const v2 = strengthBrief();
    v2.generated_at = "2026-06-12T09:00:00.000Z";
    persistBrief(v2, { dir, db, force: true });
    const v3 = strengthBrief();
    v3.generated_at = "2026-06-12T18:00:00.000Z";
    persistBrief(v3, { dir, db, force: true });

    expect(listBriefDates(db)).toEqual(["2026-06-12"]);
    const archivedJson = readdirSync(join(dir, "briefs", "_archive")).filter((f) =>
      f.endsWith(".json"),
    );
    expect(archivedJson).toHaveLength(2); // v1 and v2 archived
  });

  it("treats an orphan .json (no DB row) as existing", () => {
    persistBrief(strengthBrief(), { dir, db });
    const fresh = openDb(join(dir, "coach-2.db")); // empty DB, file still present
    try {
      expect(briefExistsForDate("2026-06-12", { dir, db: fresh })).toBe(true);
    } finally {
      fresh.close();
    }
  });
});
