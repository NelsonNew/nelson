# Deployment: always-on host + LAN access

> Follow-up to M3 (`runbrief-m3-web-dashboard.md`). Makes open-coach run as a
> persistent daemon on an always-on host (e.g. a Raspberry Pi) and reachable
> from other devices on the home network.
> Spec authority: `docs/specs/00-PROJECT-CONTEXT.md` (local-first, single user).

## Context

Since M3 the server serves the built PWA **and** the API on one origin
(single-origin mode), but `apps/server/src/index.ts` binds to `127.0.0.1` only —
by design, because the dashboard has no auth yet. On a Raspberry Pi the natural
use is headless: the Pi runs the daemon 24/7, the scheduler generates each
morning's brief on its own (`BRIEF_TIME` + boot catch-up), and you open the
dashboard from your phone/laptop on the LAN. Two gaps block that today:

1. No way to bind beyond loopback without editing code.
2. Nothing keeps the process alive across reboots/crashes.

This plan adds a `HOST` env var, a systemd unit, and the docs/caveats (auth,
HTTPS / secure context) needed to do it safely.

## Out of scope

- **Real authentication for the dashboard.** Until it exists, LAN binding is
  only appropriate on a trusted home network; the safe default stays loopback +
  SSH tunnel. Tracked under Open questions.

## Files / changes

- `apps/server/src/config/env.ts` — add `HOST: z.string().default("127.0.0.1")`
  to `EnvSchema`.
- `apps/server/src/index.ts` — replace the hard-coded `const host = "127.0.0.1"`
  with `env.HOST`; keep the boot log line; update the loopback comment to point
  here. (Tests: a small unit asserting the schema default; the bind itself is
  exercised manually — see Verification.)
- `.env.example` — document `HOST` (default `127.0.0.1`; `0.0.0.0` exposes on the
  LAN — trusted networks only, no auth yet).
- `deploy/open-coach.service` — committed systemd unit template:

  ```ini
  [Unit]
  Description=open-coach (local-first AI performance coach)
  After=network-online.target
  Wants=network-online.target

  [Service]
  Type=simple
  User=pi
  WorkingDirectory=/home/pi/nelson
  EnvironmentFile=/home/pi/nelson/.env
  ExecStart=/usr/bin/node apps/server/dist/index.js
  Restart=on-failure
  RestartSec=5

  [Install]
  WantedBy=multi-user.target
  ```
- `README.md` — already carries a deployment pointer to this plan; extend it with
  the final `HOST` + secure-context notes when this lands.

## Build & install (on the Pi)

```bash
pnpm install                              # builds better-sqlite3 for arm64
pnpm --filter @open-coach/web build
pnpm --filter @open-coach/server build
sudo cp deploy/open-coach.service /etc/systemd/system/
sudo systemctl enable --now open-coach
```

Requires **64-bit Raspberry Pi OS** + Node ≥ 20: `better-sqlite3` ships a prebuilt
arm64 binary, so `pnpm install` does not compile. (32-bit OS falls back to
building from source — needs `build-essential` + `python3`.)

## Secure-context caveat (important for the PWA)

Service workers — and therefore **offline mode** and **install-to-home-screen** —
only register in a *secure context*: HTTPS, or `localhost`. A bare
`http://<pi-lan-ip>:5599` is **not** a secure context, so over plain-HTTP LAN you
get a working live dashboard but no offline/installable PWA. To keep the PWA
features over the network, pick one:

- **SSH tunnel** (`ssh -L 5599:localhost:5599 pi@pi`) — the client sees
  `localhost`, so the context stays secure; zero extra infra. Best default for
  occasional access, and needs no LAN binding at all.
- **Tailscale** — gives the Pi an HTTPS name (MagicDNS): secure context +
  remote access without opening ports.
- **TLS reverse proxy** (Caddy / nginx with a local CA or mkcert cert) in front
  of `:5599`.

Plain `HOST=0.0.0.0` over `http://<ip>` is fine if you only want the live
dashboard on the LAN and don't need offline/install.

## Verification

1. `HOST=0.0.0.0 pnpm --filter @open-coach/server start` → reach
   `http://<pi-ip>:5599` from another device; brief + gauges render.
2. Default (no `HOST`) still binds loopback only — a request from another host
   is refused.
3. `systemctl status open-coach` shows active; `sudo reboot` → it comes back up
   and (past `BRIEF_TIME`) the morning brief is generated automatically.
4. Via SSH tunnel / HTTPS: the service worker registers and an offline reload
   still shows the last cached brief.

## Definition of done

- [ ] `HOST` env var (default `127.0.0.1`); `index.ts` honors it.
- [ ] `.env.example` + `README.md` document `HOST` and the secure-context caveat.
- [ ] `deploy/open-coach.service` committed; `enable --now` survives reboot.
- [ ] `pnpm -r typecheck && pnpm -r test` green.

## Open questions

- **Dashboard auth** — the real unlock for safe remote access. Options: a reverse
  proxy with basic auth, an app-level token/session, or leaning on Tailscale ACLs
  so no app-level auth is needed. Deserves its own plan before exposing the
  dashboard beyond a trusted LAN.
- A `pnpm deploy` helper (both builds + `systemctl restart`) to make updates
  one command?
