# KOBE-985: MCP-3 progress and cancellation for connector tool calls

- **Status:** merged (PR #968)
- **Branch / worktree:** `kobe-985-mcp-progress-cancel` in `../Kobe-wt985`
- **Depends on:** KOBE-1011..1014 (MCP-1a..1d, merged); spike notes in `KOBE-990.md` (MCP-3)

## Plan

1. mcp-proxy upstream client: `progressToken` on `tools/call` (SDK `onprogress`), progress from
   the response's SSE stream in both eras; cancellation per era.
2. mcp-proxy route: relay progress to the server (rate-limited, latest wins), ask the server
   whether the run goes on, cancel on Stop / Pi's cancel / Pi gone / timeout.
3. Server: progress ticket on every allow, `/progress` internal route, `tool.progress` event.
4. Web: the tool card shows the newest progress while the call runs.
5. Guide + release note.

## Decisions

- **Cancellation per era (spike):** modern = abort the HTTP request only (the SDK aborts the
  per-request stream; nothing else is sent, no DELETE). Legacy = `notifications/cancelled
{requestId, reason}` in the session, then the DELETE, in that order. The SDK's own
  fire-and-forget cancel notice raced `client.close()` and the call's aborted signal, so the
  proxy's fetch swallows it (local 202) and `endSession` sends it itself (bounded by the same
  `maxPendingDeletes` budget, 5 s timeout). A stateless legacy server gets the notice without a
  session id.
- **What triggers a cancel** (`mcp.ts`): the call's deadline (as before), Pi's
  `notifications/cancelled` for the request (pi-mcp 1.6.1 sends one when the tool is aborted and
  does not abort its POST; matched per replica by sandbox, connector, thread and JSON-RPC id),
  Pi's request closing, and the server answering `409 run_not_active` to a progress report or
  run check. The proxy runs 2 replicas, so the server check is the reliable path: with no
  progress for 5 s the relay sends a bare check. Pi then gets a tool error "The call was stopped
  before the connector's server answered; …" (`outcome: cancelled` in the proxy log).
- **Relay pacing:** at most one report per 500 ms and one in flight; newer progress replaces the
  waiting one; checks every 5 s without progress (`progress-relay.ts`). Upstream values are
  validated (finite, non-negative progress; positive total; message without control characters,
  cut to 500).
- **Progress ticket** (`mcp/progress-ticket.ts`): HMAC from the server secret with its own purpose,
  TTL 15 min, claims team/user/sandbox/thread/run/connector/tool/Pi name/canonical input digest
  (same digest as MCP Apps captures). Every allow carries `progress.ticket`; an older proxy
  ignores it, an older server sends none (no relay).
- **Which card:** the proxy cannot know Pi's tool call id (Pi sends no `_meta` id), so the server
  puts the event on the one open `tool.call` of the run with the ticket's Pi tool and canonical
  input (as `apps/claim.ts` does); none or several open: nothing shown, the run check still
  answers.
- **Event:** `tool.progress {tool_call_id, tool, progress, total?, message?}`, persisted like every
  event (≤ 2/s per call by the relay, server limiter 40 burst / 10 per s per sandbox). Not
  audited: the call's decision already is.
- **Web:** `ToolActivity.progress`; `ToolProgress` (message, "3 of 10", `<progress>`; polite live
  region) shown only while the card is running.

## Open questions (for Chris or the coordinator)

- None blocking. A Pi-side abort that lands on the other proxy replica while the run keeps going
  (Pi's own tool timeout) is not cancelled upstream until the call's deadline; a run Stop is.

## Evidence (acceptance criteria → test or command output)

- Upstream, both eras (SDK 2.5 modern server, fake session legacy server, SDK stateless legacy):
  `services/mcp-proxy/src/upstream-progress.test.ts` (progress heard; modern abort ends the
  request with no notice/DELETE; legacy `notifications/cancelled` then DELETE, on stop and on
  timeout).
- Relay: `progress-relay.test.ts`; route: `mcp-progress.test.ts` (relay to server, no ticket = no
  token, cancel on server `ended`, on Pi's `notifications/cancelled`, on Pi gone);
  `server-client.test.ts` (report shape, 202/409 mapping, allow's ticket).
- Server: `mcp/progress-ticket.test.ts`; `mcp/mcp.progress.db.test.ts` (ticket on allow, event on
  the open call only, 409 after Stop, refusals) and the other `src/mcp` DB suites green.
- Protocol: `events.test.ts` (`tool.progress` schema). Web: `lib/chat/live.test.ts`,
  `components/chat/tool-progress.test.tsx`.
- Docs: guide `connectors-and-apps.md#progress-and-stop`, `for-agents/working-in-a-sandbox.md`;
  release note `2026-12-16-2223-connector-progress-and-stop.yaml`.
