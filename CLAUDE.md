# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**open-coach**: a local-first, self-hosted AI performance coach for hybrid athletes. Each morning it pulls training data (Hevy) and recovery data (Polar) via REST, compresses them into a deterministic snapshot, asks Claude (via the Agent SDK, on the user's own subscription) to plan the day's workout, creates the routine in Hevy via MCP, and persists a structured **Brief** (JSON + Markdown) that a local PWA renders.

The design lives in `docs/specs/` and is the authority for all implementation. Read in order:

1. `00-PROJECT-CONTEXT.md` — architecture, non-negotiable principles, fixed stack
2. `01-OUTPUT-SCHEMA.md` — the Brief contract (zod schema, invariants, Markdown/SQL mirrors)
3. `02-RUNBRIEF-CORE.md` — the runBrief engine, scheduler, Cowork inbox, failure modes
4. `03-ONBOARDING.md` — the interview that compiles `athlete.json` + the coach prompt

When code and spec conflict, the spec wins; `briefSchema.ts` is required to match spec 01 verbatim.

## Commands

```bash
pnpm install
pnpm test          # all packages (vitest)
pnpm typecheck     # all packages (tsc --noEmit)

# Single package
pnpm --filter @open-coach/server test
pnpm --filter @open-coach/server test:watch

# Single test file / single test
pnpm --filter @open-coach/server exec vitest run src/store/briefSchema.test.ts
pnpm --filter @open-coach/server exec vitest run -t "rejects readiness red"
```

## Architecture

pnpm workspace (`apps/*`), Node ≥ 20, TypeScript strict with `noUncheckedIndexedAccess`. `apps/server` is ESM with NodeNext resolution — relative imports need explicit `.js` extensions (e.g. `from "./briefSchema.js"`).

- `apps/server` — Fastify backend: REST connectors (Hevy, Polar), the `runBrief()` engine (Agent SDK call), store (better-sqlite3 + flat files under `data/`), node-cron scheduler with boot-time catch-up, chokidar inbox watcher.
- `apps/web` — React + Vite PWA dashboard. Placeholder, not yet scaffolded. Renders persisted Briefs only.
- `data/` — personal data, gitignored, created at runtime (`briefs/`, `coach.db`, `inbox/`).

**Current state:** implemented so far: the Brief contract (`apps/server/src/store/briefSchema.ts`), extraction/repair glue (`apps/server/src/agent/extractBrief.ts`), and the full snapshot read side (`apps/server/src/connectors/`: normalized capability interfaces in `sources.ts`, Hevy/Polar REST connectors, provider registry, `athleteConfig.ts` for `data/athlete.json` — template in `docs/examples/athlete.example.json` — and `buildSnapshot()`/`assembleSnapshot()` in `snapshot.ts`), all with tests. A live `data/athlete.json` and the first compiled `apps/server/src/agent/prompts/coach.system.md` now exist (both gitignored); the onboarding interview that regenerates them is spec'd in `docs/specs/03-ONBOARDING.md` (web wizard not yet built). Engine (`runBrief`), scheduler, store, inbox, and web app are spec'd but not yet built.

### Non-negotiable principles (from spec 00)

1. **Read in code, write through the agent.** All data *reading* happens in TypeScript connectors and is compressed into a snapshot (≤ ~1,500 tokens). The agent's only tool surface is the write path (Hevy `create_routine`, allowlisted). This is the #1 cost control.
2. **The Brief contract is the only interface.** Engines (agent-sdk / cowork inbox / manual) are swappable; anything producing valid Brief JSON is legitimate. The dashboard and trends endpoints never call the model — they render persisted data only.
3. **Local-first, single user.** SQLite + flat files. Markdown briefs carry YAML frontmatter for Obsidian/Dataview.
4. **One workout per day.** Refuse a second brief for the same date unless `force` (which archives the old pair to `data/briefs/_archive/`).
5. **The coach system prompt is a compiled, stable artifact** (`apps/server/src/agent/prompts/coach.system.md`) — keep it byte-identical across days for prompt caching; dates and volatile values go in the daily message only.

### Validation flow

`validateBrief()` = `BriefV1.parse()` (zod, throws `ZodError`) + cross-field invariants (throws `BriefInvariantError` with **all** violations collected, so the single repair round can feed the model the complete error list). Invariants: strength types need loads and no run; run types the inverse; rest/mobility need neither; readiness `red` forces downgrade to `easy_run | rest | mobility_skill`. One-brief-per-date is enforced at persist time, not in the validator.

Agent output is sentinel-delimited (`===BRIEF_JSON=== … ===END_BRIEF_JSON===`); extraction → parse → invariants, max one repair message, second failure writes the transcript to `data/briefs/_failed/` and persists nothing.

## Conventions

- Stack choices in spec 00 are fixed — do not substitute libraries.
- Conventional commits.
- License: AGPL-3.0 (see `LICENSE`).
- Brief Markdown: German prose in the body (the coach speaks German), English keys in YAML frontmatter; comma decimals in prose, dot decimals in frontmatter/JSON.
- The Agent SDK API surface and billing changed on 2026-06-15 — verify the current `query()` options at https://platform.claude.com/docs/en/agent-sdk/typescript before locking call signatures in `runBrief.ts`, and cite the docs in code comments where behaviour may drift.
