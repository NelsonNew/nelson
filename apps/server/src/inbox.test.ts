import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inboxDir, inboxDoneDir, inboxRejectedDir } from "./config/env.js";
import { openDb, type DB } from "./store/db.js";
import { getBrief } from "./store/queries.js";
import { readState } from "./state.js";
import { processInboxFile } from "./inbox.js";

// A valid cowork brief WITHOUT engine/model — those are defaulted by the inbox.
function coworkBrief(): Record<string, unknown> {
  return {
    schema_version: 1,
    date: "2026-06-14",
    generated_at: "2026-06-14T05:00:00.000Z",
    block: { name: "Strength Peak W2", week: 2, phase: "volume" },
    readiness: {
      score: 70,
      level: "green",
      flags: [],
      inputs: {
        sleep_h: 7,
        nightly_recharge: "OK",
        ans_charge: 6,
        acute_cardio_load: 40,
        acute_muscle_load: 30,
        kubios_readiness: null,
      },
    },
    workout: {
      type: "pull",
      title: "Pull W2 – Kreuzheben",
      rationale: "Cowork.",
      hevy_routine_id: null,
      skill_primers: [],
      mobility_required: [],
    },
    loads: [
      { lift: "deadlift", exercise_template_id: null, kg: 150, scheme: "4x4", rpe_target: 7.5 },
    ],
    run: null,
    nutrition_note: "",
    flags_for_user: [],
    tomorrow_preview: "",
  };
}

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "open-coach-inbox-"));
  db = openDb(join(dir, "coach.db"));
  mkdirSync(inboxDir(dir), { recursive: true });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function drop(name: string, content: unknown): string {
  const path = join(inboxDir(dir), name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  return path;
}

describe("processInboxFile", () => {
  it("persists a valid cowork brief and moves it to _done", () => {
    const src = drop("2026-06-14.json", coworkBrief());
    const result = processInboxFile(src, { dir, db });

    expect(result.status).toBe("persisted");
    expect(existsSync(src)).toBe(false); // source moved
    expect(existsSync(join(inboxDoneDir(dir), "2026-06-14.json"))).toBe(true);

    const stored = getBrief(db, "2026-06-14");
    expect(stored?.workout.title).toBe("Pull W2 – Kreuzheben");
    expect(stored?.engine).toBe("cowork"); // defaulted
    expect(stored?.model).toBeNull(); // defaulted
  });

  it("rejects an unknown schema_version loudly without persisting", () => {
    const src = drop("2026-06-14.json", { ...coworkBrief(), schema_version: 2 });
    const result = processInboxFile(src, { dir, db });

    expect(result.status).toBe("rejected");
    if (result.status === "rejected") expect(result.reason).toContain("schema_version");
    expect(existsSync(join(inboxRejectedDir(dir), "2026-06-14.json"))).toBe(true);
    expect(getBrief(db, "2026-06-14")).toBeNull(); // nothing persisted
  });

  it("rejects a schema-invalid brief and records an error for the dashboard", () => {
    const bad = coworkBrief();
    delete bad.workout; // required → zod failure
    const src = drop("2026-06-14.json", bad);
    const result = processInboxFile(src, { dir, db });

    expect(result.status).toBe("rejected");
    expect(existsSync(join(inboxRejectedDir(dir), "2026-06-14.json"))).toBe(true);
    expect(getBrief(db, "2026-06-14")).toBeNull();
    expect(readState({ dir }).lastError?.message).toContain("2026-06-14.json");
  });

  it("rejects an invalid-readiness brief (red + strength) via cross-field invariants", () => {
    const bad = coworkBrief();
    (bad.readiness as { level: string }).level = "red"; // red forces a downgrade
    const src = drop("2026-06-14.json", bad);
    const result = processInboxFile(src, { dir, db });
    expect(result.status).toBe("rejected");
    expect(getBrief(db, "2026-06-14")).toBeNull();
  });

  it("rejects unparseable JSON", () => {
    const src = drop("2026-06-14.json", "{ not valid json");
    const result = processInboxFile(src, { dir, db });
    expect(result.status).toBe("rejected");
    expect(existsSync(join(inboxRejectedDir(dir), "2026-06-14.json"))).toBe(true);
  });

  it("clears a prior lastError when a valid brief lands", () => {
    // seed an error, then a good brief should clear it
    processInboxFile(drop("bad.json", "{nope"), { dir, db });
    expect(readState({ dir }).lastError).not.toBeNull();
    processInboxFile(drop("2026-06-14.json", coworkBrief()), { dir, db });
    expect(readState({ dir }).lastError).toBeNull();
  });
});
