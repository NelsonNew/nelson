# open-coach

A local-first, self-hosted AI performance coach for hybrid athletes
(strength + endurance + skills). See `docs/specs/` for the full design:

1. `00-PROJECT-CONTEXT.md` — architecture and non-negotiable principles
2. `01-OUTPUT-SCHEMA.md` — the Brief contract (the only interface)
3. `02-RUNBRIEF-CORE.md` — the generation engine

## Layout

```
apps/server   Fastify backend: connectors, runBrief engine, store (SQLite)
apps/web      React + Vite PWA dashboard (placeholder, not yet scaffolded)
data/         personal data — gitignored, created at runtime
```

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
```

## License

[AGPL-3.0](LICENSE)
