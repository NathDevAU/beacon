# Beacon — Roadmap

Re-planned June 2026 after the gap analysis (`GAP-ANALYSIS.md`). Direction: evolve from
*job control plane* to **agent-native job plane** — self-hosted, zero-account, works with
API keys / local models, Windows-first. Steps are tracked in the exocortex `beacon`
project DAG.

## v1 — job control plane over Tailscale (done, 2026-06-07)
- [x] Zero-dep daemon: REST + SSE, bearer auth, static PWA serving
- [x] Job lifecycle: spawn, buffered+live output, stdin, tree-kill
- [x] Installable PWA: new job, presets, job list, live log view, stdin, kill
- [x] Tailscale-IP binding by default; token generator
- [x] End-to-end verification over Tailscale (REST, SSE, stdin, kill, traversal, UI)

## Phase 1 — Durable foundation
- [ ] **Job persistence**: JSONL journal per job on disk; daemon restart restores history
      (running jobs marked `orphaned`); bounded retention
- [ ] **Windows Service** install (NSSM per `scripts/SERVICE.md`) → true cold-start:
      answer the phone with no terminal open
- [ ] **git init** + first commit (config.json stays gitignored)

## Phase 2 — Reach
- [ ] **Push notifications** via ntfy (self-hostable; topic per host): job finished/failed,
      agent awaiting input
- [ ] **Presets manager** in the PWA (CRUD, persisted server-side — not just config-file)

## Phase 3 — Agent-native sessions (the headline)
- [ ] **Spike**: validate `claude -p --input-format stream-json --output-format stream-json`
      end-to-end — event shapes, permission request flow (`--permission-mode` /
      control protocol), `--resume`; document findings
- [ ] **`agent` job type** in the daemon: structured event journal instead of raw chunks;
      stdin carries user turns; expose permission requests as awaitable decisions
- [ ] **PWA agent view**: chat-style renderer (messages, tool-call cards, diffs),
      approve/deny buttons, send follow-up turns, resume past sessions
- [ ] Wire "agent awaiting input/permission" into push (Phase 2)

## Phase 4 — Parallel tasks & review
- [ ] **Worktree-per-task**: spawn agent jobs in isolated git worktrees
- [ ] **Task queue**: queue tasks, run-next-when-slot-free (mini-kanban: queued → running
      → review → done)
- [ ] **Diff review from phone**: per-task diff viewer; commit / merge / discard actions

## Phase 5 — Fleet
- [ ] **Multi-host registry**: PWA remembers several daemons; pick where to run
- [ ] Aggregated job list across hosts; per-host push topics

## Later / product track
- [ ] PTY-backed jobs via `node-pty` (feature-flagged) for *generic* TUIs — superseded for
      the Claude case by Phase 3 (ADR-007)
- [ ] Per-device tokens + revocation
- [ ] Self-hosted zero-knowledge relay + E2E for off-tailnet use (only if shipping to
      others — revisits ADR-002/006)
- [ ] Voice control (Happy-style); native app (Expo) if PWA limits bite

## Known limitations (current)
- Single host. No push. No persistence (restart loses history). Claude runs print-mode
  only. Trusts any tailnet node bearing the token.
