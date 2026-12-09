# KOBE-954: event-stream readers tolerate control events before their tool.call

- **Status:** in review (PR #TBD)
- **Branch / worktree:** `kobe-954-event-order-readers` in `../Kaiju-wt954`
- **Depends on:** KOBE-953 (#886)

## Plan

Since KOBE-953 the sandbox agent's control lane sends `policy.check` and the tool frames after
it ahead of queued `pi.event`s, so under a backlog the server can append a call's
`approval.requested`, `approval.resolved`, `policy.denied`, `file.edit_proposed` (and the other
server-written, tool-named events: `artifact.*`, `file.opened`, `skill.draft_saved`,
`memory.updated`) before that call's `tool.call`. `tool.call` and `tool.result` both come from
`pi.event` (bulk lane, FIFO), so their order against each other is unchanged. Find every reader
of `run_events` / the event stream and check it for a "tool.call first" assumption.

## Decisions

- **One reader assumed it: the web tool clock** (`apps/web/lib/chat/tool-clock.ts`, KOBE-871).
  `approval.requested` without a clock was ignored, so an approval that came before its call
  was never subtracted: with the call landing during the wait the card counted the wait as run
  time (the guide promises "without the approval wait"); landing after the allow, the time from
  the allow to the call was lost. Fix: an `approval.requested` with no clock starts it there,
  waiting (the call was running by then: the check is sent from `tool_execution_start`); a later
  `tool.call` keeps it. With no backlog nothing changes (the call's clock exists first).
- **Docs:** no guide change. The card now shows what `chat/composer.md` already says.

### Readers checked (ac-1)

| Reader                                                                         | Reads                                                     | Verdict                                                                                                |
| ------------------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| web `lib/chat/live.ts` (live reducer, also history replay)                     | every event, keyed by `tool_call_id`                      | tolerant (`withTool` creates on first sight; checked in KOBE-953); now pinned by a test                |
| web `lib/chat/tool-clock.ts`                                                   | call / approval / result times                            | **assumed call first: fixed** + tests                                                                  |
| web `thread-controller/history.ts` `liveFileRequest`                           | newest `file.opened` / `file.edit_proposed`               | tolerant (payload only)                                                                                |
| web `lib/files/editor-state.ts`, `lib/notebooks/executions.ts`                 | proposal / notebook payloads                              | tolerant (payload only)                                                                                |
| server `sandbox-wire/run-latency.ts` (tool spans)                              | Pi-translated `tool.call` → `tool.result` only            | tolerant (never sees server events; call/result order unchanged)                                       |
| server `apps/claim.ts` (MCP app results)                                       | `tool.result` → `tool.call` input                         | tolerant (call/result order unchanged)                                                                 |
| server `skills/detect.ts`, `skills/usage.ts`                                   | `tool.result` → `tool.call` input                         | tolerant (same)                                                                                        |
| server `threads/agent-files.ts` (thread file map)                              | write/edit call+result pairs; proposals on their own      | tolerant: proposals never need a call (already pinned: `thread-files.db.test.ts` seeds proposals only) |
| server `sync-conflicts/store.ts`, `artifacts/content-checks.ts`                | `tool.call` (+ its result)                                | tolerant (no control events)                                                                           |
| server `threads/stats.ts`, `skills/evals/runner.ts`                            | count of `policy.denied`                                  | tolerant (count, no join)                                                                              |
| server `admin-summary/queries.ts`, `smart-starters/gather.ts`                  | `tool.result` only                                        | tolerant                                                                                               |
| server `threads/admin-redaction.ts`                                            | per-event redaction of `tool.result`                      | tolerant (stateless)                                                                                   |
| server `skills/drafts/saves.ts`, `projects/from-proposal.ts`                   | `skill.draft_saved` / `file.edit_proposed` payloads       | tolerant (payload only)                                                                                |
| server `routes/workspace-proposal-frame.ts`, `workspace-files/versions.ts`     | `file.edit_proposed` by `proposal_id`                     | tolerant                                                                                               |
| server `routes/thread-file-edits.ts`, `sandbox-wire/file-edit-propose.ts`      | `file.edit_proposed` by path                              | tolerant                                                                                               |
| server `notebooks/*`, `egress/thread-blocked.ts`, `feedback/store.ts`          | notebook / egress / `run.started` events                  | tolerant (no tool.call join)                                                                           |
| server `runs/run-prompt*.ts`, `server-calls/service.ts`, `runs/lifecycle.ts`   | `run.started` / `entry.committed` / `run.completed`       | tolerant                                                                                               |
| server `routes/thread-markers.ts`                                              | approvals table, `run.failed`                             | tolerant (not the stream's order)                                                                      |
| server `event-stream/read.ts`, `routes/run-events.ts`, SSE                     | pages by `seq`                                            | tolerant (transport; no interpretation)                                                                |
| server `retention/compaction.ts`, `purge.ts`, `table-sweeps.ts`                | deletes by run / age                                      | tolerant                                                                                               |
| transcript export (`retention/export*.ts`), memory learn pass                  | `thread_entries`, not the event stream                    | not a reader                                                                                           |
| admin MCP (`kaiju-mcp/*`)                                                      | audit log, counts                                         | not a reader                                                                                           |
| orbit-eval image                                                               | its own inspect-ai environment                            | not a reader                                                                                           |
| e2e clients (`gate2/3/4/7`, `gate-apps`)                                       | filter by type; gate4 waits for any `tool.call`           | tolerant (no order between a call and its approval)                                                    |

## Open questions (for Chris or the coordinator)

- Not a fix here (member-visible, needs a decision): the approval card renders inside its tool
  card, which exists once `tool.call` (or the entry) arrives. Under a backlog the card therefore
  shows only when the queued events drain (KOBE-953 measured up to ~80 s for a 512 KiB
  proposal); "Waiting for your approval" above the composer shows at once. Nothing is lost and
  approvals wait an hour. If wanted, a follow-up could open the tool card from the approval.

## Evidence (acceptance criteria → test or command output)

- **ac-1:** the table above (grep of `run_events` and every event-type literal across
  `services/`, `apps/web`, `packages/`, `images/`, `e2e/`).
- **ac-2:** `apps/web/lib/chat/tool-clock.test.ts` "tool clock when the approval comes before
  its call (KOBE-954)" (3 tests) and `live.test.ts` "control events before their tool.call
  (KOBE-954)" "leaves the approval wait out…": red before the fix (4 failed), green after.
  `live.test.ts` "keeps each call's approval, denial and proposal, and one tool part per call"
  pins the reducer's tolerance (green before and after).
- **Checks:** `pnpm verify` (see PR).
