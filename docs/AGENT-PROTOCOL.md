# Agent protocol — stream-json spike findings (Phase 3)

Validated against **Claude Code 2.1.168** on this host (June 2026). This is the basis for
beacon's `agent` job type (ADR-007: structured stream-json, not PTY).

## Invocation

```
claude -p [initialPrompt]
  --output-format stream-json      # NDJSON events on stdout
  --input-format  stream-json      # NDJSON user turns / control responses on stdin
  --verbose                        # REQUIRED for full streaming with stream-json output
  --permission-mode <mode>         # default | acceptEdits | plan | bypassPermissions
  [--resume <sessionId>]           # continue a prior session
  [--model <model>] [--add-dir ...] [--allowedTools ...]
```

- `--output-format stream-json` **requires** `--verbose` (confirmed).
- Flags confirmed present: `--input-format`, `--output-format`, `--permission-mode`,
  `--resume`, `--session-id`, `--replay-user-messages`, `--include-partial-messages`,
  `--allowedTools` / `--disallowedTools`, `--append-system-prompt`, `--max-turns`.

## Output events (stdout, one JSON object per line)

Every event carries `session_id`. Observed `type` values:

| type | shape (relevant fields) | meaning |
|------|------------------------|---------|
| `system` / `subtype:"init"` | `session_id`, `tools`, `model`, `cwd`, `permissionMode` | session start — **capture `session_id` here for resume** |
| `system` / `subtype:"hook_started"\|"hook_response"` | `hook_name`, `output`, `exit_code` | local hook noise — low-priority |
| `assistant` | `message.content[]` = `{type:"text",text}` and/or `{type:"tool_use",id,name,input}` | a model turn |
| `user` | `message.content[]` = `{type:"tool_result",tool_use_id,content}` | tool results fed back |
| `result` | `subtype` (`success`/`error_*`), `result` (final text), `is_error`, `num_turns`, `total_cost_usd`, `usage` | **terminal** — the turn/session ended |

(Partial/streaming deltas appear as `stream_event` when `--include-partial-messages` is set;
beacon does not enable that — whole assistant messages are enough for a phone.)

## Input events (stdin, NDJSON)

Follow-up user turn:

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"now run the tests"}]}}
```

## Permission / control protocol

With `--input-format stream-json`, an approval request surfaces as a control request and the
process waits for a control response on stdin:

```json
// emitted on stdout:
{"type":"control_request","request_id":"req_1",
 "request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm -rf build"}}}

// beacon writes to stdin in reply:
{"type":"control_response",
 "response":{"subtype":"success","request_id":"req_1","response":{"behavior":"allow"}}}
// deny form:
{"type":"control_response",
 "response":{"subtype":"success","request_id":"req_1","response":{"behavior":"deny","message":"not now"}}}
```

**Status:** the `can_use_tool` control shape is implemented to the documented Agent SDK
control protocol. It can vary across CLI versions, so `daemon/lib/agent.js` handles it
defensively: any `control_request` flips the job to `awaiting` and surfaces a card; the
`/decision` endpoint writes the `control_response`. If a given CLI build doesn't emit
control requests for the chosen `--permission-mode`, run the agent with
`permissionMode:"bypassPermissions"` (fully autonomous) or `"acceptEdits"` — both validated
to stream without blocking.

## How beacon maps this

- Spawn per the invocation above; parse each stdout line into a job buffer record
  `{stream:"event", kind, data}` (kinds: `system`/`assistant`/`tool_use`/`tool_result`/
  `result`/`control`). Non-JSON lines are kept as raw `stderr`/`stdout` records.
- `session_id` from the init event is stored on the job for `--resume`.
- A `control_request` (or `result` with a pause) sets `job.awaiting` → drives ntfy push and
  the PWA approve/deny card.
- `result` → terminal status (`exited` on success, `failed` on `is_error`).
- Follow-up turns and decisions are written to the child's stdin as NDJSON.
