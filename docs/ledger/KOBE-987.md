# KOBE-987: MCP-5 MCP Tasks extension: long-running connector tool calls

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #974)
- **Branch / worktree:** `kobe-987-mcp-tasks` in `../Kobe-wt987`
- **Depends on:** KOBE-990 (spike, D-6), KOBE-1011/1012 (modern-era client, stored protocol),
  KOBE-985 (progress ticket and run check; this branch was stacked on it). KOBE-986 (MCP-4,
  elicitation) owns answering `input_required`.
- **Docs:** guide `connectors-and-apps.md#long-running-tasks`, for-agents
  `working-in-a-sandbox.md`; release note `2026-12-19-0612-connector-long-tasks.yaml`; audit rows
  `mcp.task.*` (generated table).

## Plan (as built)

1. **mcp-proxy:** `tasks.ts` bounds the extension's shapes (`resultType: "task"`, `taskId`,
   `status`, `ttlMs`, `pollIntervalMs`; `tasks/get` result/error). The upstream session declares
   `io.modelcontextprotocol/tasks` and `acceptResultType("tools/call", "task")` only when the
   server's allow says `tasks: true`; `taskRequest()` sends `tasks/get` / `tasks/cancel` (modern
   era only, `Mcp-Name` = taskId via the SDK). `task-park.ts`: a task answer is reported to the
   server under the KOBE-985 progress ticket; Pi gets "running as a long-running task … end your
   turn"; a task the server did not take (or a run stopped meanwhile) is cancelled upstream at
   once. `task-requests.ts`: `POST /internal/v1/tasks` on the internal listener (routes key,
   registered URL check), the server's poll and cancel with the member's credential.
2. **db:** `connector_tasks` (team table, ENABLE + FORCE RLS, canonical policy, migration
   0301 + custom 0302; probe fixture; deletion plan `settings` step). Thread key
   `ON DELETE SET NULL (thread_id)` (custom SQL, as thread_app_results' run key), so a deleted
   conversation's task is still cancelled. No break-glass, no legal-hold guard: ids, state and
   the connector's status line only, never input or result.
3. **server:** allow carries `tasks: true` (progress ticket present, not an MCP App tool, task
   caller configured). `POST /internal/v1/mcp/connectors/{id}/tasks` stores the task, writes
   `tool.task` on the call's card, audits `mcp.task.created`. `ConnectorTaskPoller` (every server
   replica, 2 s tick): per Workspace `FOR UPDATE SKIP LOCKED` + lease token; polls via the proxy;
   completed → `submitMessage` as the thread owner with client key `connector-task:<id>` (a
   second replica or a retry gets the same run) and the server-only `<connector-task>` message;
   failed / expired / upstream gone → card says so (`mcp.task.failed`); Stop (run `cancelled`),
   the card's Stop task (`POST /v1/threads/{id}/connector-tasks/{task}/cancel`, owner only), or a
   deleted thread → `tasks/cancel` (`mcp.task.cancelled`, cause). `GET …/connector-tasks` lists
   the thread's tasks for the cards.
4. **protocol:** `tool.task` event; `connector-task.ts` (states, view schema, the result message
   and its imitation check, refused in member messages, steer, queued edits and schedules).
5. **web:** `ThreadTasksProvider` + `ToolCardTask` (state line, connector message, Stop task;
   refresh every 5 s while a task is open); posted results render as "Connector task finished".

## Decisions

- TK-1 (Chris 2026-12-18): park and resume, as in the brief; built as above.
- Bounds: poll every 2–60 s (default 5 s when the connector names none); TTL honoured within
  1 min–24 h (null = 24 h); 8 failed polls or resume attempts in a row give up; lease 2 min.
- Only a completed task resumes the agent. A failed or expired task updates the card only
  (TK-1 wording); a completed result with `isError` posts as "ended with an error".
- A task already finished at creation is polled at once rather than trusted from the report.
- `input_required` is stored and shown as "waiting for input" (seam for KOBE-986: the poller just
  keeps polling it; MCP-4 adds `tasks/update` with `inputResponses`). No KOBE-986 files edited.
- Upstream-side cancellation of its own task (`cancelled` from `tasks/get`) ends the card without
  an audit row (Kaiju sent nothing).
- The poller runs in server replicas (which already reach the proxy's internal port), not the
  scheduler process.
- Team deletion removes rows by cascade without `tasks/cancel` (the Workspace and its credentials
  are going away).

## Open questions (for Chris or the coordinator)

- Should a failed or expired task also wake the agent (so it can tell the member), or is the card
  enough? Built: card only.
- Is 24 h the right cap for waiting on a task (CI and exports may run longer)?

## Evidence (acceptance criteria → test or command output)

- Proxy against a fake modern upstream (`services/mcp-proxy/src/mcp-tasks.test.ts`, 11 tests):
  extension declared only with `tasks: true`; task reported and Pi told it is parked; cancelled
  upstream when not stored or the run ended; `/internal/v1/tasks` get/cancel, `Mcp-Name` header,
  failed task error, refusals.
- Server (`services/server/src/mcp/tasks/connector-tasks.db.test.ts`, 10 tests, two replicas):
  store once + `tool.task` + audit without the upstream id; 409 when stopped; poll → reschedule;
  a new poller on the other replica resumes after a "restart"; two replicas racing poll once and
  create one resumed run and one audit row; cancel on Stop, on the card's Stop task and on thread
  deletion (row dropped); expiry; failed task; give-up after repeated failed polls.
- RLS: `connector_tasks` probe fixture; `@kaiju/db` probe, catalog and deletion-plan suites pass.
- Web: `thread-tasks.test.tsx` (card states, Stop task request, posted result), `live.test.ts`.
- Protocol: `connector-task.test.ts`, `events.test.ts` (`tool.task`).
