# Shared `@open-coach/contract` package

> Follow-up to `runbrief-m3-web-dashboard.md` (its open question). Resolves the
> hand-mirrored Brief type in `apps/web/src/types.ts`.
> Spec authority: `docs/specs/01-OUTPUT-SCHEMA.md` (the Brief contract).

## Context

The Brief contract is the only interface between engines and views (spec 00,
principle #2). Today its definition lives in
`apps/server/src/store/briefSchema.ts` (zod `BriefV1` + cross-field invariants +
`validateBrief`). M3 could not import it without dragging zod and the server's
NodeNext/node deps into the browser bundle, so it **hand-mirrors** a structural
`Brief` type in `apps/web/src/types.ts`. That mirror can silently drift from the
schema — exactly the failure the "one contract" principle exists to prevent.

The fix the M3 plan flagged: extract a tiny, dependency-light workspace package
that owns the contract, so the server and the web app consume one definition.

## Key insight — type-only import keeps zod out of the browser

`briefSchema.ts` depends on nothing but `zod` and is pure (no node, no fs, no
fastify). If the contract package exports both the zod schema **and** the
inferred type, then:

- the **server** imports the runtime schema (`BriefV1`, `validateBrief`,
  `BriefInvariantError`) as it does today;
- the **web** app imports `import type { Brief } from "@open-coach/contract"` —
  a type-only import is erased at build time, so **zero zod ships to the
  browser**.

So there is no real "schema vs. generated-types" trade-off: ship the schema,
and let the web take the type only. No codegen step to maintain.

## Files

- `pnpm-workspace.yaml` — add `packages/*` to the `packages:` globs.
- `packages/contract/package.json` — name `@open-coach/contract`, `type:module`,
  `dependencies: { zod }`, `exports` pointing at the built (or `tsx`-resolved)
  entry. Mirror the server's ESM/NodeNext setup so server imports need no change
  in style.
- `packages/contract/tsconfig.json` — extends `tsconfig.base.json`; emits `.d.ts`
  + `.js` (so the web's `tsc --noEmit` and bundler both resolve types and the
  server gets runtime).
- `packages/contract/src/briefSchema.ts` — **moved verbatim** from
  `apps/server/src/store/briefSchema.ts` (schema, enums, `Load`/`Run`,
  invariants, `validateBrief`, `BriefInvariantError`, `SCHEMA_VERSION`). It must
  still match spec 01 byte-for-byte (CLAUDE.md rule).
- `packages/contract/src/index.ts` — re-export the public surface.

## Migration

1. Move `briefSchema.ts` (and its test) into `packages/contract/src/`; keep the
   test passing there.
2. In `apps/server`: add `@open-coach/contract` as a workspace dependency
   (`workspace:*`); replace `from "./briefSchema.js"` /
   `from "../store/briefSchema.js"` with `from "@open-coach/contract"`. A thin
   `store/briefSchema.ts` re-export can bridge the change to minimize churn, then
   be removed. `queries.ts` re-exports `BriefV1` — keep that working.
3. In `apps/web`: add `@open-coach/contract` (`workspace:*`); delete the
   hand-mirrored `Brief`/`Load`/`Run`/enum types from `src/types.ts` and replace
   with `import type { Brief, ... } from "@open-coach/contract"`. Keep the
   **HTTP response DTOs** (`BriefResponse`, `UsageResponse`, `GenerateResponse`,
   `TrendsResponse`, `LastError`) where they are unless we also lift them into
   the package — see Decisions.
4. `pnpm install` to wire the workspace links; `pnpm -r typecheck && pnpm -r test
   && pnpm --filter @open-coach/web build`.

## Decisions to make

- **DTO ownership.** The Brief itself clearly belongs in `contract`. The HTTP
  envelope shapes (`/api/brief`, `/usage`, `/generate`, `/trends`) are the
  server↔web wire contract too — lifting them into `contract` (or a sibling
  `@open-coach/api-types`) removes the other hand-mirror. Recommend: add an
  `http.ts` to `contract` and have both sides import it.
- **Build vs. source resolution.** Simplest is to publish built `dist` + `.d.ts`
  and let `tsc --build` order the workspace. Confirm Vite resolves the workspace
  package in dev (it will, via the `exports`/`types` fields).

## Definition of done

- [ ] `briefSchema.ts` lives only in `packages/contract`; no duplicate Brief
      definition anywhere (`grep` for `schema_version` finds one source).
- [ ] `apps/web/src/types.ts` no longer declares `Brief` — it imports the type.
- [ ] `pnpm -r typecheck`, `pnpm -r test`, and the web build all pass; the web
      bundle still contains no zod (spot-check `dist/assets/*.js`).
- [ ] The byte-identical-to-spec-01 invariant on the schema still holds.

## Out of scope — PWA icon assets (the M3 plan's other open question)

M3 ships a dependency-free placeholder generator (`apps/web/scripts/gen-icons.mjs`,
a green gauge ring on the dark theme) plus `public/icon.svg`. Replacing these
with real brand artwork is a design task, tracked separately — not part of this
package extraction.
