# Beacon

A self-hosted, always-on **control plane for AI coding agents and long-running jobs**,
driven from your phone. Your files and execution stay **local**; your devices reach the
daemon over a **Tailscale** private mesh — no inbound ports, no cloud relay, no source
code leaving your machine.

**Zero npm dependencies** (Node built-ins only) · installable **PWA** *and* native **Android APK** · runs anywhere Node does.

> Beacon is **not** a clone of Claude Code Remote Control. Anthropic's first-party Remote
> Control already does interactive session steering well. Beacon fills the gaps that leaves:
> a durable **job control plane**, **API-key / local-model** operation, **cold-start from
> the phone**, and **multi-host** fleets. See [docs/DECISIONS.md](docs/DECISIONS.md) for the
> full rationale and competitive landscape.

## What it does

**Foundation (v1)**
- Start arbitrary commands as tracked **jobs** (builds, tests, scripts, `claude -p` runs).
- **Stream live output** to your phone (Server-Sent Events); buffered + replayed on reconnect.
- **Send stdin** to a running job, and **kill** it (full process-tree kill on Windows).
- Installable **PWA** served by the daemon itself; **bearer-token auth** bound to Tailscale.

**v2 (June 2026) — agent-native job plane**
- **Durable**: jobs persist to a JSONL journal and survive a daemon restart; jobs left
  running by a crashed daemon restore as `orphaned`. Ships a Windows Service installer
  (`scripts/install-service.ps1`) for true cold-start.
- **Push**: ntfy notification when a job finishes/fails or an agent **needs your input**.
- **Agent sessions**: drive **Claude Code** over its headless stream-json interface — a
  chat view with tool-call cards, **Approve/Deny** permission prompts, follow-up turns, and
  **resume**. Works with **API keys and local models** (see [docs/AGENT-PROTOCOL.md](docs/AGENT-PROTOCOL.md)).
- **Parallel tasks & review**: a task **queue** (concurrency-capped) with **worktree-per-task**
  isolation; review the **diff** from your phone and **commit / merge / discard**.
- **Fleet**: a **multi-host registry** in the PWA — switch between daemons and see an
  aggregated job list. (Per-host push is inherent: each daemon has its own ntfy topic.)
- **Presets** manager (CRUD) in the PWA, persisted server-side.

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

## Install on your phone

You have two install paths — both bundle the **same** vanilla-JS UI and talk to your daemon
over its Tailscale address with the token:

1. **PWA (no build):** open the daemon URL in mobile Chrome/Safari and *Add to Home Screen*.
   Instant, auto-updates when the daemon updates, but subject to browser PWA limits.
2. **Native APK:** a thin **Capacitor** WebView wrapper in [`app/`](app/) packages the UI as
   a real installable app (`au.com.devicenzi.beacon`) with its own launcher icon. Preferred
   over a TWA because Beacon is plain HTTP on a private `100.x` IP — Capacitor bundles the
   assets locally and permits cleartext to the daemon. Full guide:
   [app/BUILD-APK.md](app/BUILD-APK.md).

   ```powershell
   cd app
   npm install
   npm run build:debug   # sync UI -> www, then gradlew assembleDebug
   # -> app/android/app/build/outputs/apk/debug/app-debug.apk
   ```

   Toolchain (validated): **Android Studio** with its bundled **JDK 21**, Android **SDK
   Platform 36** + Build-Tools, **Gradle 8.11.1** (wrapper auto-downloads), **AGP 8.9.1**.

## Architecture (three tiers)

```
 ┌─────────────┐      Tailscale mesh       ┌────────────────────────────┐
 │  Phone /     │  (WireGuard, no ports)   │  Agent daemon (this repo)   │
 │  Browser     │ ───────────────────────► │  daemon/server.js           │
 │  or APK      │   HTTPS-equivalent over   │   • REST + SSE API          │
 │  (same UI)   │   the private tailnet     │   • job manager (child_proc)│
 │              │                           │   • serves the PWA          │
 └─────────────┘                           └────────────────────────────┘
                                                  runs on your machine,
                                                  files + execution local
```

The relay tier is intentionally **Tailscale**, not a custom server, for v1. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/ROADMAP.md](docs/ROADMAP.md).

## Layout

| Path | Purpose |
|------|---------|
| `daemon/server.js` | HTTP + SSE server, routing, static PWA serving |
| `daemon/lib/jobs.js` | Job + agent lifecycle: spawn, buffer, stream, stdin, kill, status hook |
| `daemon/lib/persistence.js` | JSONL job journals: persist, restore, orphan-detect, retention |
| `daemon/lib/agent.js` | Claude stream-json protocol: argv, NDJSON parse, turns, decisions |
| `daemon/lib/queue.js` | Task queue: concurrency cap, lifecycle, worktree review actions |
| `daemon/lib/worktree.js` | `git worktree` wrappers (isolation, diff, commit, merge) |
| `daemon/lib/notify.js` | ntfy push on job/agent state changes |
| `daemon/lib/presets.js` | Server-side preset store (CRUD) |
| `daemon/lib/auth.js` | Constant-time bearer-token check |
| `daemon/lib/config.js` | Config + env resolution |
| `daemon/public/` | The PWA (vanilla JS, zero build step) + launcher icons |
| `app/` | Capacitor Android wrapper (native APK) |
| `assets/` | Source SVGs for the launcher icon (full + transparent) |
| `scripts/` | `gen-token.js`, `start-daemon.ps1`, `install-service.ps1`, service notes |
| `docs/` | Architecture, decisions (ADRs), roadmap, gap analysis, agent protocol |

## Runtime

Plain Node.js (built-ins only — **zero npm dependencies**) so it runs anywhere Node does
with nothing to install. Tested on Node v24 / Windows Server 2025.

## Security note

The daemon trusts anyone who presents the token **and** can reach the bound IP. Keep it
bound to the Tailscale interface (default), keep the token secret (`config.json` is
gitignored), and you have a private, authenticated channel with no public attack surface.
Do **not** bind to `0.0.0.0` on an untrusted network.

## License

MIT
