# 03 — Onboarding (Config + Coach Prompt Compilation)

> Defines the interview wizard in `apps/web` that produces the two artifacts the
> engine needs before it can run: `data/athlete.json` (the static half of the
> snapshot, spec 02 §2) and `apps/server/src/agent/prompts/coach.system.md` (the
> compiled system prompt, spec 02 §3). Depends on the config schema in
> `connectors/athleteConfig.ts` and the snapshot contract in `02-RUNBRIEF-CORE.md`.
> The chat interview of 2026-06-12 is the manual reference instance of this flow —
> it produced the first `data/athlete.json` and `coach.system.md`.

## 1. Purpose & artifacts

The engine has two inputs that onboarding owns. One interview, two outputs:

| Artifact | Schema / source | Tracked in git? | Reaches the model via |
|---|---|---|---|
| `data/athlete.json` | `AthleteConfigSchema` (`connectors/athleteConfig.ts`) | no — `data/` is gitignored | the **daily snapshot** (spec 02 §2): `profile`, `block`, `calendar` |
| `apps/server/src/agent/prompts/coach.system.md` | compiled from `coach.system.template.md` + answers | no — holds personal goals | the **system prompt** (spec 02 §3), unchanged across days |
| `apps/server/src/agent/prompts/coach.system.template.md` | hand-authored, placeholder-filled | **yes** | — (compile input only) |

**Routing rule (the load-bearing invariant).** Every answer goes to exactly one of
two destinations, and the rule is mechanical:

- **Volatile or numeric → `athlete.json` only.** Body weight, HFmax, the Z2 band,
  block start date, planned RPE band, event dates, tracked-lift substrings. These
  change over time and reach the model through the *daily* snapshot, never the
  prompt — that is what keeps `coach.system.md` byte-stable and cacheable
  (spec 00 #5, spec 02 §9).
- **Stable or narrative → `coach.system.md` (template placeholders).** Athlete
  identity (name, birth year, height), the ordered goal list, the season-structure
  narrative, the nutrition phase. No dates, no measured values, no block week.

If a value would need to change to stay correct next month, it belongs in
`athlete.json`, not the prompt. The output contract (schema, sentinels, the Hevy
tool instruction) is **not** part of the template — it is appended in code at call
time (spec 02 §3).

## 2. Prefill from connectors (read-only, principle #1)

The wizard pre-fills suggestions by *reading in code* through the capability
sources (`connectors/sources.ts`), never by letting the model browse APIs. All
prefill is best-effort: a failed read leaves the field blank with a note, the user
fills it in manually.

| Field | Source | Derivation |
|---|---|---|
| `tracked_lifts.*` substrings | `StrengthSource.strengthWorkouts()` (Hevy) | distinct recent exercise titles → suggest case-insensitive substrings (e.g. „Kreuzheben (Langhantel)" → `"kreuzheben"`) |
| `profile.easy_run_hr` | computed from `hr_max` | classic Zone-2: `min`/`max` ≈ 65–75 %, `ceiling` ≈ 77 % of HFmax; user confirms |
| `profile.body_kg`, birth year | provider user/physical info (Polar `get_user_info`) | see caveat below |

**Profile caveat (transactional source).** The current `RecoverySource` interface
stops at `sleepNights` / `recharges` / `dailyLoad` / `dailyActivity` — it exposes
**no** user-info read. Profile prefill therefore needs either an optional
`profileInfo()` capability added to the recovery provider, or a one-off provider
read inside the onboarding endpoint. Polar's physical info is **transactional**
("no new data" once consumed), so prefill is a one-time best-effort convenience;
`athlete.json` is the lasting home of the profile and is hand-maintained afterwards
(consistent with `docs/plans/buildSnapshot.md`). HFmax may fall back to an
age estimate (≈ 220 − age from birth year) when no provider value is available.

## 3. Interview steps

Seven steps; each captures fields and routes them per §1. The wizard validates the
assembled `athlete.json` against `AthleteConfigSchema` before the final step.

1. **Profil** → `profile.body_kg`, `profile.hr_max`, `profile.easy_run_hr`
   (athlete.json); name, birth year, height (template). Z2 band prefilled from HFmax.
2. **Block** → `block.name`, `block.phase`, `block.start_date`, `block.planned_rpe`
   (athlete.json). `block.week` is **never** entered — the snapshot derives it from
   `start_date` (`snapshot.ts`).
3. **Events** → `events[]` `{ date, label }` (athlete.json). Surfaced to the model
   as `calendar.next_events` (next 3 ≥ today); they appear in the prompt only as
   season-structure *roles* (e.g. „Halbmarathon als Zwischenziel"), never as dates.
4. **Ziele (priority order)** → the ordered goal list (template). The order is the
   tie-breaker the coach applies when goals conflict.
5. **Ernährung** → nutrition phase descriptor, e.g. „leichter Überschuss" (template);
   informs the coach's `nutrition_note` guidance.
6. **Regeln** → `block.rules[]` (athlete.json; reach the model as `snapshot.block.rules`).
   The template's training-rules section paraphrases the persistent ones, but the
   authoritative live list is always the snapshot.
7. **Review & Compile** → shows both rendered artifacts side by side → `POST /onboarding/complete`.

## 4. Compilation

`coach.system.md` = `coach.system.template.md` with placeholders substituted from
the stable/narrative answers. Placeholder convention: `{{path}}`, e.g.
`{{athlete.name}}`, `{{athlete.birth_year}}`, `{{goals_ordered}}`,
`{{season_structure}}`, `{{nutrition_phase}}`. The template carries every section
of the compiled prompt verbatim (Rolle, Datenbasis, Athlet, Ziele, Saisonstruktur,
Trainingsregeln, Lastkalibrierung, Readiness-Politik, Ernährungskontext) and only
the personalized stable spans are placeholders. Compilation must not emit any
volatile value (a lint step rejects digits that look like weight/HFmax/dates in the
output, outside of placeholders that resolve to stable prose).

## 5. Server endpoints

| Endpoint | Behaviour |
|---|---|
| `GET /onboarding/status` | reports which artifacts exist (`athlete.json`, `coach.system.md`) and whether `athlete.json` currently parses — drives "needs onboarding" vs. "ready" in the UI |
| `GET /onboarding/prefill` | runs the §2 reads and returns suggested values + per-field source/error notes; never writes |
| `POST /onboarding/complete` | body = full answers. Assemble `athlete.json` → `AthleteConfigSchema.parse` (reject with the zod error list on failure, write nothing). Compile the prompt. Write **both** files atomically (temp file + rename). Refuse to overwrite an existing pair unless `force: true`. |

`force` archives the previous artifacts to a gitignored, timestamped path under
`data/` (e.g. `data/_archive/onboarding/coach.system.<ts>.md` +
`athlete.<ts>.json`) before writing — personal data stays in the `data/` tree
(spec 00 #3), mirroring the brief-archive rule in spec 01 §2.

## 6. Stability & re-onboarding

After compilation the file is the authority: `coach.system.md` is user-editable and
must stay **byte-identical across days** so the Agent SDK can cache the system
prompt (spec 02 §9). Nothing in the daily run rewrites it. Re-onboarding is an
explicit recompile (`POST /onboarding/complete` with `force: true`) — it is the only
path that changes the prompt, and it archives the prior version. Edits the user
makes by hand survive until the next explicit recompile.
