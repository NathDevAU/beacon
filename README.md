# Beacon

A self-hosted, always-on **control plane for AI coding agents and long-running jobs**,
driven from your phone. Your files and execution stay **local**; your devices reach the
daemon over a **Tailscale** private mesh — no inbound ports, no cloud relay, no source
code leaving your machine.

> Beacon is **not** a clone of Claude Code Remote Control. Anthropic's first-party Remote
> Control already does interactive session steering well. Beacon fills the gaps that leaves:
> a durable **job control plane**, **API-key / local-model** operation, **cold-start from
> the phone**, and **multi-host** fleets. See [docs/DECISIONS.md](docs/DECISIONS.md) for the
> full rationale and competitive landscape.

## What v1 does

- Start arbitrary commands as tracked **jobs** (builds, tests, scripts, `claude -p` runs).
- **Stream live output** to your phone (Server-Sent Events).
- **Send stdin** to a running job, and **kill** it (full process-tree kill on Windows).
- Survive client disconnects — output is buffered server-side and replayed on reconnect.
- Installable **PWA** served by the daemon itself (add to Android home screen).
- **Bearer-token auth**, bound to your Tailscale IP so only your tailnet can reach it.

## Quick start

```powershell
# 1. Generate a config + token
node scripts/gen-token.js

# 2. Start the daemon (binds to your Tailscale IP by default)
node daemon/server.js
#   or: ./scripts/start-daemon.ps1

# 3. On your phone (joined to the same tailnet), open:
#      http://<this-host-tailscale-ip>:8765
#    paste the token shown at startup, "Add to Home screen".
```

Find this host's Tailscale IP with `tailscale ip -4`.

## Architecture (three tiers)

```
 ┌─────────────┐      Tailscale mesh       ┌────────────────────────────┐
 │  Phone /     │  (WireGuard, no ports)   │  Agent daemon (this repo)   │
 │  Browser     │ ───────────────────────► │  daemon/server.js           │
 │  (PWA)       │   HTTPS-equivalent over   │   • REST + SSE API          │
 │              │   the private tailnet     │   • job manager (child_proc)│
 └─────────────┘                           │   • serves the PWA          │
                                           └────────────────────────────┘
                                                  runs on your machine,
                                                  files + execution local
```

The relay tier is intentionally **Tailscale**, not a custom server, for v1. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

## Layout

| Path | Purpose |
|------|---------|
| `daemon/server.js` | HTTP + SSE server, routing, static PWA serving |
| `daemon/lib/jobs.js` | Job lifecycle: spawn, buffer, stream, stdin, kill |
| `daemon/lib/auth.js` | Constant-time bearer-token check |
| `daemon/lib/config.js` | Config + env resolution |
| `daemon/public/` | The PWA (vanilla JS, zero build step) |
| `scripts/` | `gen-token.js`, `start-daemon.ps1`, service install notes |
| `docs/` | Architecture, decisions (ADRs), roadmap |

## Runtime

Plain Node.js (built-ins only — **zero npm dependencies**) so it runs anywhere Node does
with nothing to install. Tested on Node v24 / Windows Server 2025.

## Security note

The daemon trusts anyone who presents the token **and** can reach the bound IP. Keep it
bound to the Tailscale interface (default), keep the token secret, and you have a private,
authenticated channel with no public attack surface. Do **not** bind to `0.0.0.0` on an
untrusted network.
