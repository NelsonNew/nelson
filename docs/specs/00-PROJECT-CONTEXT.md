# open-coach — Project Context

> Read this file first. It defines the architecture and the non-negotiable principles.
> `01-OUTPUT-SCHEMA.md` defines the data contract. `02-RUNBRIEF-CORE.md` defines the
> generation engine. Build in that order.

## What this is

A **local-first, self-hosted AI performance coach** for hybrid athletes (strength +
endurance + skills). Every morning it:

1. Pulls recent training data (Hevy) and recovery data (Polar) via REST,
2. Compresses them into a small deterministic snapshot,
3. Asks Claude (via the Claude Agent SDK, authenticated with the **user's own
   Claude subscription**) to plan today's workout inside a fixed periodization,
4. Has the agent create the workout as a routine in Hevy (via the Hevy MCP server),
5. Persists the result as a structured **Brief** (JSON + Markdown) that a local
   PWA dashboard renders.

The app runs on the machine where the user already uses Claude. No hosted backend.
No third-party token handling. Each user authenticates their own subscription via
`claude setup-token` (Agent SDK usage draws from their personal Agent SDK credit).

## Architecture

```
┌────────────────────────── localhost ──────────────────────────┐
│                                                               │
│  apps/web (React+Vite PWA)        apps/server (Fastify)       │
│  Dashboard / Trends / Onboarding  ──── REST ────┐             │
│         ▲ reads only                            │             │
│         │                                       ▼             │
│         │                          ┌─────────────────────┐    │
│  data/briefs/*.{md,json} ◄─────────│ runBrief() engine   │    │
│  data/coach.db (SQLite)  ◄─────────│ (Agent SDK call)    │    │
│         ▲                          └─────────┬───────────┘    │
│         │                                    │                │
│  data/inbox/*.json  ◄── Cowork mode          │ MCP (write     │
│  (chokidar watcher ingests,                  ▼  path only)    │
│   same validator)                  Hevy MCP: create_routine   │
│                                                               │
│  connectors/ (plain REST, no LLM): Hevy API, Polar AccessLink │
└───────────────────────────────────────────────────────────────┘
```

## Non-negotiable principles

1. **Read in code, write through the agent.** All data *reading* (Hevy workouts,
   Polar sleep/recharge/load) happens in TypeScript connectors via REST and is
   compressed deterministically into a snapshot (~1–2k tokens). The agent never
   browses raw APIs to "look around". The agent's only tool surface is the
   **write path**: creating the Hevy routine. This is the #1 cost control —
   Pro users only have a $20/month Agent SDK credit.

2. **The Brief contract is the only interface.** Generation engines are swappable
   (Agent SDK mode, Cowork inbox mode, manual paste). Anything that produces a
   valid Brief JSON is a legitimate engine. The dashboard and trends NEVER call
   the model — they render persisted data only. Zero tokens for display.

   **Two-tier model.** Tier 1 is the cheap automatic daily brief above. Tier 2 is
   an opt-in, **billed, cached on-click deep-dive** per brief section
   (`runDeepDive`, spec 02 §7b): a deliberate user click invokes the model once
   for depth on demand, and the result is persisted, so repeat views cost nothing.
   This is the **only** model call a user action triggers from the dashboard
   besides `/generate`; the automatic render still never calls the model. Deep-dives
   are supplementary — never part of the Brief contract (spec 01).

3. **Local-first, single user per install.** SQLite + flat files under `data/`
   (gitignored). Markdown briefs carry YAML frontmatter so an Obsidian vault can
   point at `data/briefs/` and query via Dataview.

4. **One workout per day.** The engine must refuse to produce a second brief for
   the same date unless `--force` regeneration is requested (which overwrites).

5. **The coach prompt is a compiled artifact.** `apps/server/src/agent/prompts/coach.system.md`
   is generated once by the onboarding interview and is user-editable afterwards.
   It is stable across days → structure the API call so the system prompt is
   cacheable; only the daily snapshot changes.

## Stack (fixed choices, do not substitute)

| Concern | Choice |
|---|---|
| Runtime | Node ≥ 20, TypeScript strict, pnpm workspaces (`apps/server`, `apps/web`) |
| Server | Fastify |
| DB | better-sqlite3 (synchronous, single user — fine) |
| Validation | zod (single source of truth for the Brief schema) |
| Scheduling | node-cron + boot-time catch-up (see 02) |
| File watching | chokidar (Cowork inbox) |
| Agent | `@anthropic-ai/claude-agent-sdk` (TypeScript) |
| Frontend | React + Vite, PWA (manifest + service worker caching the latest brief) |
| Charts | recharts, computed from SQLite aggregates in the server |

## Environment (`.env.example`)

```bash
# Claude — created via `claude setup-token` (1-year OAuth token).
# If the user is logged into Claude Code locally, the SDK can also pick up
# stored credentials; the env var is the explicit/portable path.
CLAUDE_CODE_OAUTH_TOKEN=

# Connectors
HEVY_API_KEY=            # requires Hevy Pro
POLAR_ACCESS_TOKEN=      # Polar AccessLink OAuth access token
POLAR_USER_ID=

# Behaviour
BRIEF_TIME=06:30         # local time the daily brief should exist by
TZ=Europe/Berlin
PORT=5599
MODEL_DAILY=claude-sonnet-4-6        # cost-efficient default
MODEL_WEEKLY=claude-opus-4-8         # optional, weekly review only
```

## Repository conventions

- All personal data lives under `data/` — gitignored from day one.
- Specs in `docs/`, this file set included.
- Conventional commits; licensed under AGPL-3.0 (decided 2026-06-11, was
  previously pending between MIT and AGPL).
- Cite the Agent SDK docs in code comments where behaviour may drift:
  the SDK and its billing model changed on 2026-06-15 (Agent SDK credit pool);
  verify current API surface at https://platform.claude.com/docs/en/agent-sdk/overview
  before locking the call signature in `runBrief.ts`.
