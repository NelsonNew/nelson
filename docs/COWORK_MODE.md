# Cowork mode (zero-credit engine)

open-coach's generation engines are swappable — anything that produces a valid
**Brief** (schema version 1, see `docs/specs/01-OUTPUT-SCHEMA.md`) is a
legitimate source (principle #2). The default engine is the Agent SDK call in
`runBrief()`, which spends Agent SDK credit. **Cowork mode** is the alternative:
you let a Claude Cowork scheduled task do the planning on your subscription's
included Cowork allowance, and open-coach just ingests the result. No Agent SDK
credit is spent by the server.

## How it works

```
Cowork scheduled task                    open-coach server
─────────────────────                    ─────────────────
runs the SAME coach prompt
+ OUTPUT CONTRACT
        │
        ▼
writes <date>.json to a folder  ──sync──▶  data/inbox/<date>.json
                                                   │ chokidar (inbox.ts)
                                                   ▼
                                           schema_version == 1?
                                           validateBrief (+ invariants)
                                                   │
                                  ┌────────────────┴───────────────┐
                                  ▼                                ▼
                          persistBrief()                    move to _rejected/
                          move to _done/                    record lastError
                          (same path as the SDK)            (dashboard toast)
```

The inbox watcher (`apps/server/src/inbox.ts`) watches `data/inbox/*.json`:

- **Unknown `schema_version`** → rejected loudly to `data/inbox/_rejected/`
  (spec 01 §5); never coerced.
- **Valid Brief** → persisted via the same `persistBrief()` the SDK uses
  (`.json` + `.md` + SQLite row + metric explosion), source moved to
  `data/inbox/_done/`.
- **Invalid Brief** (bad JSON, zod failure, or cross-field invariant violation)
  → moved to `data/inbox/_rejected/`, and the error is recorded in
  `data/state.json` so the dashboard can surface a toast.
- **A brief already exists for that date** → rejected (open-coach refuses to
  silently overwrite a day's plan; one workout per day, principle #4). Archive
  or remove the existing pair first if you really want to replace it.

## Authoring the Cowork brief

The Cowork task must emit a Brief that satisfies the contract. Two fields are
defaulted by the inbox if your task omits them, so you don't have to hard-code
the engine identity:

- `engine` → defaults to `"cowork"`
- `model` → defaults to `null`

Everything else must be present and valid — most importantly:

- `schema_version: 1`
- `date`: `YYYY-MM-DD`
- `generated_at`: an ISO 8601 timestamp
- the readiness / workout / loads / run invariants (spec 01 §3):
  - strength types (`push|pull|lower|shoulders_arms`) need `loads` and `run: null`
  - run types (`easy_run|long_run|tempo_run|intervals`) need `run` and empty `loads`
  - `rest` / `mobility_skill` need neither
  - readiness `level: "red"` forces `easy_run | rest | mobility_skill`

The cleanest setup is to give your Cowork task the **same compiled coach system
prompt** (`apps/server/src/agent/prompts/coach.system.md`) and the **same OUTPUT
CONTRACT** (spec 02 §3) the SDK engine uses, then have it write the JSON between
the sentinels to a file in the synced inbox folder instead of calling a tool.

## Why use it

- **Zero Agent SDK credit.** Planning runs on your Cowork allowance.
- **Same downstream.** The Brief contract is the only interface, so the
  dashboard, trends, and Markdown/Obsidian output are identical regardless of
  which engine produced the brief.
- **Fallback.** If the Agent SDK credit pool is exhausted (the `/usage` gauge
  flags `credit_low` past 80% of `AGENT_SDK_BUDGET_USD`), Cowork mode keeps the
  daily brief flowing.
