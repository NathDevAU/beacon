# Beacon — Gap Analysis & Next Evolution (June 2026)

Full review: spec vs built, landscape refresh, gaps in both directions, and the thesis for
v2+. Companion to `DECISIONS.md` (ADRs) and `ROADMAP.md` (phased plan).

---

## 1. Spec vs built

Original spec: *run Claude Code from Android; files stay local; start/check execution
remotely.* Repositioned (ADR-001) as a **job control plane** targeting the gaps first-party
Remote Control leaves.

| Spec item | Status | Notes |
|-----------|--------|-------|
| Run jobs from phone over Tailscale | ✅ built & verified | REST + PWA, Tailscale-IP bind |
| Live output, stdin, kill | ✅ built & verified | SSE w/ replay, tree-kill on Windows |
| Files/execution stay local | ✅ by construction | No relay, no cloud |
| Auth | ✅ | Constant-time bearer token |
| Claude Code as a job | ⚠️ partial | `claude -p "…"` works; opaque text only — no tool-call visibility, no approve/deny, no resume |
| Cold start from phone | ❌ missing | Daemon must be started in a terminal; Windows Service not installed (`scripts/SERVICE.md` notes only) |
| Survive daemon restart | ❌ missing | Jobs live in memory; restart loses all history |
| Multi-host | ❌ missing | Single daemon, single host |
| Push notifications | ❌ missing | Must poll the PWA |
| Interactive TUI | ❌ deferred | Was planned as PTY; superseded — see §4 |
| Git hygiene | ❌ missing | `D:\Claude\beacon` is not a git repo |

**Verdict:** v1 honestly delivers "run/watch/kill anything from the phone" but fails the
two halves of the original spec that matter most in practice: *continue using Claude Code
remotely* (only print-mode, no interaction) and *checked on from here or remotely at any
time* (no service, no persistence, no push).

## 2. Landscape refresh (what changed since February)

| Tool | June 2026 state | Movement |
|------|-----------------|----------|
| **Anthropic Remote Control** | Server mode: `--capacity` (default 32 concurrent sessions), `--spawn worktree`, each connecting device gets an isolated worktree under `.claude/worktrees/`; background sessions retire→wake | Becoming a *session fleet manager* — but still claude.ai login only, **API keys refused**, Claude-only, session-centric |
| **Happy Coder** (OSS) | Now wraps Codex too; bidirectional desktop↔mobile sync, voice, push, multi-session spawn; E2E relay | Strongest OSS reference; still session-mirroring through its own relay |
| **Omnara** (YC S25) | Desktop/web/mobile/Watch; **push when agent needs input**; **one-tap diff approve/reject**; voice; cloud continuation if host goes offline; $9/mo unlimited; built on Claude Agent SDK; web+mobile clients Apache-2.0 | The product to beat for *agent UX on a phone* |
| **Vibe Kanban** | Bloop shut down Apr 2026 → community-maintained OSS; kanban over worktree-per-task, 10+ agents, diff review in-board, MCP card creation | Proved the **task-queue + worktree** model |
| **Conductor** | $22M raised; parallel agents in isolated worktrees with merge tooling | macOS-only |
| **New entrants** | AgentsRoom Mobile, RemoteCode/RemoteAI (iOS), Cosyra (cloud container + touch terminal), CodeAgentsMobile | Crowded session-mirror space; none are job-plane or Windows-first |

Industry read: commentators expect plain "remote access" to be absorbed into the agent
tools themselves. That kills the *session-mirror* category — and validates beacon's
job-plane positioning — but it raises the bar: the next beacon must be **agent-native**,
not just process-native.

## 3. Gap analysis

### Gaps beacon still uniquely fills (defend these)

1. **Arbitrary jobs, not just agents** — builds, tests, training runs, deploys. Nobody
   else gives those a phone-friendly durable registry.
2. **API-key / local-model operation** — Remote Control refuses API keys; Omnara/Happy
   assume their own account/relay. Beacon works with whatever runs on the host.
3. **No third party in the path** — Tailscale-only; no relay, no vendor account, no cloud.
4. **Windows-first** — VibeTunnel/Conductor are Mac; most others are cloud or Linux-leaning.
5. **Multi-host fleet potential** — everything else is single-host or cloud-centric.

### Gaps in beacon (what the field now makes table stakes)

| Gap | Who proved it matters | Severity |
|-----|----------------------|----------|
| No push when a job/agent needs attention | Omnara, Happy, AgentsRoom | **Critical** — a control plane you must poll isn't one |
| No durability (memory-only jobs, no service) | — basic ops hygiene | **Critical** — restart loses everything; can't cold-start |
| Claude is an opaque text job (no tool-call view, no approve/deny, no resume) | Omnara's one-tap approve; Remote Control | **High** — this *is* "continue using Claude Code remotely" |
| No diff review from phone | Omnara, Vibe Kanban | **High** |
| No worktree-per-task parallelism / task queue | Vibe Kanban, Conductor, Remote Control server mode | **Medium** — the "doomscrolling gap" insight: queue next task while one runs |
| Single host | (beacon's own roadmap) | **Medium** |
| No PTY for generic TUIs | VibeTunnel | **Low** — see §4 |

## 4. The next evolution: agent-native job plane

**Thesis.** Keep the job control plane as the foundation; add a first-class **agent
session** job type built on Claude Code's headless interface
(`claude -p --input-format stream-json --output-format stream-json`, the same surface the
Agent SDK wraps). Structured events — assistant messages, tool calls, permission requests,
results — render natively in the PWA as cards with **approve/deny buttons and diff views**,
which is dramatically better on a phone than mirroring a TUI.

This one move:
- delivers the original spec's "continue using Claude Code remotely" **without PTY**
  (ADR-007 — stream-json supersedes node-pty for the agent case; PTY drops to
  nice-to-have for generic TUIs),
- works with **API keys and local models** — the demand Remote Control structurally
  cannot serve, and beacon's clearest moat,
- composes with worktree-per-task (Vibe Kanban model) and push (Omnara model) into a
  self-hosted, zero-account, Windows-first alternative to Omnara.

**One-line positioning for v2:** *self-hosted Omnara for people who run their own keys,
their own models, and their own (Windows) machines — that also runs your builds.*

## 5. How we get there — phases

Full step detail in `ROADMAP.md`; tracked in the exocortex `beacon` project DAG.

- **Phase 1 — Durable foundation:** persist jobs to disk (JSONL journal, survive restart);
  install as Windows Service (cold start); `git init` the repo.
- **Phase 2 — Reach:** push notifications via self-hostable ntfy (job state change, agent
  awaiting input); presets manager CRUD in the PWA.
- **Phase 3 — Agent-native sessions:** spike the stream-json control surface (permission
  flow, resume) → implement `agent` job type in the daemon → PWA chat-style renderer with
  approve/deny and session resume.
- **Phase 4 — Parallel tasks & review:** worktree-per-task spawning, task queue
  (run-next-when-free), diff viewer + commit/merge from phone.
- **Phase 5 — Fleet:** multi-host registry in the PWA, aggregated job list, per-host push.
- **Later / product track:** PTY generic TUIs, per-device tokens + revocation, relay +
  E2E (only if shipping to others — ADR-002/006 revisit).
