# Beacon — Architecture

## Tiers

1. **Client** — a PWA (`daemon/public/`) served by the daemon. Vanilla JS, installable on
   Android. Talks to the daemon over REST (commands) + SSE (live output). Stores base URL +
   token in `localStorage`.

2. **Transport** — Tailscale. The phone and the host are nodes on the same WireGuard mesh;
   the PWA hits `http://<host-tailscale-ip>:8765`. No public ingress. (ADR-002)

3. **Agent daemon** — `daemon/server.js`. A zero-dependency Node HTTP server that:
   - authenticates every request (ADR-004),
   - serves the PWA,
   - exposes the job API,
   - manages job lifecycle via `daemon/lib/jobs.js`.

```
phone ──tailnet──► daemon/server.js ──spawn──► child processes (jobs)
   ▲                     │
   └──── SSE stream ◄─────┘   (buffered + live output)
```

## Job model (`daemon/lib/jobs.js`)

A **job** is a spawned OS process plus its captured output and metadata.

```
{
  id:        "a1b2c3d4e5f6",      // random hex
  label:     "npm test",          // human label (defaults to command)
  command:   "npm test",          // the shell command
  cwd:       "D:\\Claude\\ecc",   // working directory
  status:    "running" | "exited" | "failed" | "killed" | "error",
  pid:       12345,
  exitCode:  0 | null,
  signal:    null | "SIGTERM",
  startedAt: <epoch ms>,
  endedAt:   <epoch ms> | null,
  buffer:    [ { seq, stream: "stdout"|"stderr"|"system", data, t } ]  // ring buffer
}
```

- Output is captured as **chunks** (not line-split) into a bounded ring buffer
  (`MAX_RECORDS`), so memory is bounded even for chatty jobs.
- Each chunk gets a monotonically increasing `seq`. SSE clients receive the whole buffer on
  connect, then live chunks — so a reconnecting phone never loses the log tail.
- **Kill** uses `taskkill /T /F` on Windows (kills the whole tree, because `shell:true`
  wraps the real process in `cmd.exe`) and `SIGTERM` elsewhere.

## API

All endpoints require auth (ADR-004). Base path `/api`.

| Method | Path | Body / Query | Purpose |
|--------|------|--------------|---------|
| GET | `/api/health` | — | `{ ok, host, version, jobCount }` |
| GET | `/api/jobs` | — | list jobs (no buffer) |
| POST | `/api/jobs` | `{ command, cwd?, label? }` | start a job → job summary |
| GET | `/api/jobs/:id` | — | one job incl. full buffer |
| GET | `/api/jobs/:id/stream` | `?token=` | **SSE**: buffered then live chunks |
| POST | `/api/jobs/:id/input` | `{ data }` | write to job stdin |
| POST | `/api/jobs/:id/kill` | — | terminate job (tree) |
| DELETE | `/api/jobs/:id` | — | forget a finished job |
| GET | `/api/presets` | — | configured quick-launch presets |

Static: any non-`/api` path serves files from `daemon/public/` (SPA fallback to
`index.html`).

## Auth flow

```
request ─► has token configured? ──no──► allow (dev mode, logs a warning)
                 │ yes
                 ▼
   Bearer header OR ?token= matches (timingSafeEqual) ? ──no──► 401
                 │ yes
                 ▼  handle
```

## Config resolution (`daemon/lib/config.js`)

Precedence: **env var → `config.json` → default**.

| Key | Env | Default |
|-----|-----|---------|
| token | `BEACON_TOKEN` | `""` (warns: open) |
| host | `BEACON_HOST` | host's Tailscale IP if detectable, else `127.0.0.1` |
| port | `BEACON_PORT` | `8765` |
| defaultCwd | — | process cwd |
| presets | — | `[]` |

## What's deliberately NOT here (v1)

- No PTY → no full interactive TUI rendering (Claude `-p` print mode works fine). See
  ADR-001/003 and `docs/ROADMAP.md`.
- No relay, no multi-host registry, no push notifications, no E2E crypto. All in the roadmap.
