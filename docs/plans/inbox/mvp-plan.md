# Plan — nelson as open-core: free self-host now, hosted PAYG later

## Context

Goal: turn nelson into a side-hustle income stream without coworkers or social
media, starting minimal. Decision made: **open-core model** — a free,
self-hostable open-source app on GitHub, plus a paid hosted convenience tier
(pay-as-you-go: user pays the per-brief token cost + a markup for the service).

Sequencing decision: **ship the free open-source release first; build the hosted
PAYG SaaS only once real demand appears** ("can you host it for me?"). Rationale:
the hosted tier is a full multi-tenant SaaS with GDPR health-data liability,
secret storage, and billing — too much to build before knowing anyone wants it.
The free release is cheap (days, ~€0) and is itself the demand probe.

No newsletter (user dislikes them). No gym/coaching/far-future in scope now.
Distribution is GitHub + Reddit + one-time launches (no social media).

---

## Phase 1 — Free open-source release (ship now, low risk)

**1. Polish the dashboard** (`apps/web`, the merged M3 PWA) so it's presentable to
strangers: clean empty/loading states, a screenshot-worthy default view, basic
branding ("nelson").

**2. Repo hygiene + README for self-hosters.** The repo is already AGPL-3.0 and
`data/` (incl. `athlete.json`, `coach.system.md`) is gitignored — verify no
secrets are tracked before going public. README must cover: what nelson is + the
spec-00 architecture diagram, screenshots, prerequisites (Node ≥20, pnpm, **Hevy
Pro** API key, Polar AccessLink token, `claude setup-token`), `.env.example`
walkthrough, and a copy-pasteable quickstart that produces a first Brief.

**3. Make the repo public** under the existing `NelsonNew` GitHub org. Add topics
(`hevy`, `polar`, `ai-coach`, `self-hosted`, `hybrid-training`) for discovery.

**4. Landing page on GitHub Pages** (free; a separate repo + its own domain from
the freelancer site — distinct front doors, since the audiences don't overlap).
It's static-only, so the signup form is an **embedded Tally form** (free,
EU-based/GDPR-friendly with a DPA, inline or popup embed) — not a bare link, since
every extra click costs conversions. **No paid hosting needed at this stage.** With:
   - What nelson is + screenshots + the data-driven angle.
   - **Self-host** CTA → GitHub.
   - **Affiliate** link to Hevy (once approved; see below).
   - **Reddit** link (discussion + feature requests).
   - **Demand-capture for the hosted tier** across three channels — *not a
     newsletter*: the **embedded waitlist form** (primary, ownable signal), backed
     by a pinned GitHub interest issue and the Reddit threads. Keep it ~3 fields for
     signal quality: email (required) + "self-host or hosted?" + a willingness-to-
     pay question (per-brief vs small monthly); an optional "which tracker?"
     (Polar/Garmin/Whoop/Apple) doubles as an integration-demand vote. Add a consent
     checkbox + privacy-policy link (DSGVO). Form-completion count drives the
     Phase-2 gate.

**5. Community: post into existing subreddits first** (r/Hevy, r/selfhosted,
r/hybridathlete, r/polarwearables) with a "Show: open-source AI coach for Hevy +
Polar" post; gauge hosted-tier interest directly in the threads. Create your own
subreddit only later, once there's a community to sustain it. Use GitHub issues for
feature requests.

**6. Hevy partnerships outreach** — the "different argument" for affiliate:
pitch **qualified conversions, not followers**. nelson requires Hevy Pro, so every
onboarded user is/becomes a paying Pro subscriber. Send this to Hevy's
developer/partnerships contact (not the influencer affiliate form); use GitHub
stars + install count as proof. Treat Hevy income as a relationship, not a revenue
pillar (it'll be small).

**Distribution (the real risk, since no social/newsletter):** Reddit posts + a
one-time "Show HN" on Hacker News + a Product Hunt launch + GitHub topic/README
SEO. Be deliberate; discovery is the weak point.

---

## Demand gate → unlocks Phase 2

Build the hosted version only after the free release shows people want hosting,
e.g.: **~15–25 explicit "host it for me" signups** AND evidence of working
self-host adoption (stars/forks + a few confirmed installs / issues). Until then,
keep iterating the free app + content. (Matches your "depends on traction".)

---

## Phase 2 — Hosted PAYG (gated; design already scoped)

Only start once the gate clears. The hard problems are already identified, so this
is decision-making, not discovery:

- **Billing = prepaid credits, NOT per-brief card charges.** A brief's API cost is
  cents-or-less; Stripe's ~€0.25 + % per-transaction fee would exceed it. Model:
  user tops up a wallet (e.g. €10), each brief debits (passthrough token cost +
  markup). Verify current Claude API pricing to set the markup with real numbers.
- **Claude auth path differs from self-host.** Hosted calls Claude via the **API
  on your key** (per-token billing + metering), not the `setup-token`/subscription
  path. Per CLAUDE.md, verify the current Agent SDK `query()` options support an
  API-key billing path before committing `runBrief` to it; check Anthropic's
  commercial terms for building a paid product on the API.
- **Multi-tenancy.** Add accounts/auth + per-user data isolation; today's design is
  single-user SQLite + flat files (spec 00, principle 3) and must be tenant-scoped.
  New connectors stay behind the `sources.ts` capability interface, so adding
  Garmin/Whoop later (only on proven demand) is contained, not a rewrite.
- **Secret storage.** Encrypt each user's Hevy key + Polar token at rest — this
  reintroduces the "third-party token handling" spec 00 avoided; treat as a
  security surface.
- **GDPR (heaviest item).** Hosting sleep/recovery/HR = Art. 9 special-category
  data → privacy policy, explicit consent, EU hosting (e.g. Hetzner DE), data
  minimization/retention, breach plan. Get a one-off Steuerberater/lawyer check
  once revenue starts; register a Kleinunternehmer/Gewerbe; label affiliate links
  as "Werbung"; add Impressum + Datenschutzerklärung.
- **Ops.** The daily 06:30 cron is now customer-critical → monitoring/alerting +
  a support channel (GitHub issues / Reddit), because failures become tickets.

---

## Verification

**Phase 1 (do these to call it done):**
1. Clean-clone test: on a fresh machine, follow the README only → produce a real
   Brief end-to-end (connectors + `runBrief` + dashboard render). If a stranger
   can't, the README isn't done.
2. Repo is public, no secrets tracked (`git ls-files | grep -E 'athlete|coach.system|\.env'` returns nothing).
3. Landing page live with working GitHub/Reddit/affiliate links + the
   "host it for me" demand-capture button.
4. Launch posts published (Reddit + HN/PH); track **stars, self-host installs, and
   hosted-tier signups** weekly. Signups are the metric that gates Phase 2.

**Phase 2:** validated only after build — a test user tops up credits, a brief is
generated, the correct passthrough+markup is debited, and their data is isolated
from other tenants.

---

## Explicitly out of scope now

- ❌ Building the hosted SaaS before the demand gate clears.
- ❌ Newsletter / personal social-media brand.
- ❌ Coaching, courses, gym (revisit only if/when traction warrants).
- ❌ New device integrations (Garmin/Whoop/Apple Health) — only on proven demand.

## Decisions (confirmed)

- **Brand separation:** freelance under your own name / a clean professional brand;
  "nelson" stays the product name only. The two never share a brand.
- **Freelancer website (separate, parallel track):** build it — needed for your
  freelance income. Also a free **GitHub Pages** site (separate repo + domain).
  Out of nelson's scope otherwise.
- nelson landing page also on **GitHub Pages** (separate repo + domain) with a free
  external form (Tally/Formspree). **No paid hosting until Phase 2** — the static
  sites cost ~€0 (domains optional, ~€10/yr each); a VPS only enters at the hosted
  PAYG build, after the demand gate.
- **Post into existing subreddits first**; own subreddit only later.
- Demand-capture across **three channels**: signup form (primary, quantifiable,
  with a willingness-to-pay question), pinned GitHub interest issue, and Reddit
  threads. The form count is the Phase-2 gate metric.
