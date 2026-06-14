# open-coach

A local-first, self-hosted AI performance coach for hybrid athletes
(strength + endurance + skills). Each morning it pulls training (Hevy) and
recovery (Polar) data over REST, compresses it into a deterministic snapshot,
asks Claude (via the Agent SDK, on your own subscription) to plan the day, and
persists a structured **Brief** (JSON + Markdown) that a local PWA renders.

See `docs/specs/` for the full design:

1. `00-PROJECT-CONTEXT.md` — architecture and non-negotiable principles
2. `01-OUTPUT-SCHEMA.md` — the Brief contract (the only interface)
3. `02-RUNBRIEF-CORE.md` — the generation engine
4. `03-ONBOARDING.md` — the onboarding interview (`athlete.json` + coach prompt)

## Layout

```
apps/server   Fastify backend: connectors, runBrief engine, store (SQLite), scheduler, inbox
apps/web      React + Vite PWA dashboard — renders persisted Briefs only
data/         personal data — gitignored, created at runtime (briefs/, coach.db, inbox/)
```

## Setup

```bash
pnpm install
cp .env.example .env      # then fill in tokens — see Configuration
```

Generation also needs `data/athlete.json` and a compiled coach prompt
(`apps/server/src/agent/prompts/coach.system.md`) — both gitignored, produced by
the onboarding interview (`docs/specs/03-ONBOARDING.md`). Until they exist you
can still run `--dry-run` and the read-only dashboard.

## Configuration (`.env`)

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `5599` | HTTP port for the API **and** the dashboard |
| `BRIEF_TIME` | `06:30` | local time the scheduler ensures the day's brief by |
| `TZ` | `Europe/Berlin` | timezone for dates + scheduling |
| `CLAUDE_CODE_OAUTH_TOKEN` | — | Agent SDK auth (subscription billing); from `claude setup-token` |
| `ANTHROPIC_API_KEY` | — | alternative auth (API billing — **takes precedence** if both set) |
| `HEVY_API_KEY` | — | Hevy strength data (read; requires Hevy Pro) |
| `HEVY_MCP_URL` / `HEVY_MCP_AUTH` | — | Hevy MCP write path (`create_routine`); empty ⇒ routines created manually |
| `POLAR_ACCESS_TOKEN` / `POLAR_USER_ID` | — | Polar recovery/endurance data |
| `AGENT_SDK_BUDGET_USD` | `20` | ceiling for the dashboard credit gauge |

Missing connector keys degrade to *data gaps* (never a crash); missing auth makes
SDK generation fail — use the Cowork inbox or `--dry-run` until it's set.

## Running the dashboard

**Development** — hot reload, two processes:

```bash
pnpm --filter @open-coach/server dev    # API + scheduler + inbox on :5599
pnpm --filter @open-coach/web dev        # Vite dev server — open the URL it prints
```

Vite proxies `/api`, `/generate`, `/usage`, `/trends` to the server, so the app
talks to one origin during dev.

**Production** — one process serves the built app + API on a single origin:

```bash
pnpm --filter @open-coach/web build
pnpm --filter @open-coach/server build
pnpm --filter @open-coach/server start   # open http://localhost:5599
```

The server binds to `127.0.0.1` (loopback) only — the dashboard has no auth yet.
To run it always-on (e.g. a Raspberry Pi) and reach it from your phone, see
`docs/plans/deployment-and-lan-access.md`.

## Getting a brief

The dashboard **renders persisted Briefs only — it never calls the model**
(spec 00, principle #2). A Brief is produced by one of:

- **The scheduler** — automatically at `BRIEF_TIME` each day (plus a boot
  catch-up if the machine was asleep/off), whenever the server is running.
- **The dashboard** — when no brief exists for today it shows a **"Brief
  erstellen"** button (it `POST`s `/generate`); after a failed run the error
  banner's retry button does the same.
- **The CLI** — generate headless, no web:

  ```bash
  pnpm --filter @open-coach/server brief            # today
  pnpm --filter @open-coach/server brief 2026-06-14 # a specific date
  #   --dry-run   assemble + print snapshot/prompt, no model call (zero credit)
  #   --force     replace an existing brief (archives the old pair)
  #   --no-hevy   skip the Hevy write tools
  ```

## Development

```bash
pnpm test        # all packages (vitest)
pnpm typecheck   # all packages (tsc --noEmit)

# single package / file / test
pnpm --filter @open-coach/server test
pnpm --filter @open-coach/web test
pnpm --filter @open-coach/server exec vitest run -t "rejects readiness red"
```

## License

[AGPL-3.0](LICENSE)
