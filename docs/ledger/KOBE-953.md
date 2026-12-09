# KOBE-953: a paced 512 KiB proposal never gets its policy check (send queue ahead of the timeout)

- **Status:** in review (PR #886)
- **Branch / worktree:** `kobe-953-wire-control-priority` in `../Kaiju-wt953`
- **Depends on:** KOBE-943 (#868), KOBE-946 (#881)

## Plan

1. Find the queue: the sandbox agent's `SendPacer` (`services/sandbox-agent/src/wire/pacer.ts`),
   one FIFO for every outbound frame at `SANDBOX_SEND_PACE` (400 frames/s). The policy extension
   talks to the agent on its own fd-3 channel and the server dispatches `policy.check`
   synchronously (`void decidePolicyCheck`), so neither of those queues; only the pacer does.
2. Give the pacer a control lane ahead of bulk (ac-2).
3. Fold in from the #881 review: connection-level test of the prefix-type backstop; give a
   `consume` allowance back when the gate's after-allowance check refuses.

## Decisions

- **Two lanes, one set of buckets.** The pacer keeps its frame and byte token buckets (so the
  server's per-connection rate limit still holds, replays included) but holds two FIFO lanes; the
  next control frame always goes before the next bulk frame. A control frame sent while a wait
  computed for a big bulk frame is pending re-plans it, so it goes at its own next token. A
  control frame therefore waits at most one refill however long the backlog.
- **What is control** (`wire/lanes.ts`, `laneOf`): the wire's own frames (`hello`, `ping`, `pong`,
  `error`, `session.renew`) and every frame that names a `tool_call_id`: `policy.check` and the
  tool requests sent after the decision (`file.edit_propose`, `artifact.put`, `memory.*`, …).
  Those are the frames something waits on with a timeout (policy extension 60 s, a tool 30 s;
  without the tool frames in the lane, `file.edit_propose` would time out behind the same backlog
  right after the check). **Bulk** (unchanged FIFO): `pi.event` (live and replayed),
  `trace.spans`, and the frames whose order against the events could matter (`command.result`,
  `pi.exited`, `repo.status`, sync notes, notebook output, compaction results, `pi.ui_request`).
- **Order the server sees.** Under a backlog, a call's `policy.check` (and its tool frame) can now
  arrive before that call's own `message_end` / `tool_execution_start` events, so
  `approval.requested`, `policy.denied` or `file.edit_proposed` may sit before `tool.call` in the
  run's stream. Checked: the server decides from the check alone (allowances from the check, the
  gate does not look at events), and the web client keys tool state by `tool_call_id` and creates
  it on first sight (`apps/web/lib/chat/live.ts` `withTool`), so the order is tolerated. Without a
  backlog nothing changes (the pacer is a no-op under budget).
- **Timeout unchanged.** The 60 s first-reply timeout stays; with the control lane the check
  leaves within milliseconds, so it now measures the server's decision, not the queue.
- **After-allowance refusal gives the allowance back** (`gated-frame.ts`, like busy in KOBE-946):
  today only `skill.draft_save` has such a check (drafts storage not configured). Replay
  protection holds: nothing ran, the release is in the same synchronous step as the consume (no
  other frame runs between), `release` only clears `used` on an existing entry, and the next
  frame that acts consumes it, so each allowance still acts at most once (test "acts once on a
  call refused after its allowance, then retried": refused → acts → `replayed`).
- **Sandbox image changes** (sandbox-agent code); the lane's deploy rebuilds it. No wire or
  protocol change, no migration.
- **Docs:** no guide change. Nothing a member sees changes; agents now get the 512 KiB proposals
  the guide already promises (`for-agents/working-in-a-sandbox.md`, `files/file-editor.md`)
  instead of a timeout under a fast model.

## Open questions (for Chris or the coordinator)

- None blocking. `command.result` and `pi.ui_request` stay in the bulk lane on purpose (ordering
  against events); if a server command or a UI dialog ever times out behind a backlog, they can
  move to the control lane after checking that order.

## Evidence (acceptance criteria → test or command output)

- **ac-1 (local, real Pi 1.6.1 + faux model, `SANDBOX_SEND_PACE`):**
  `kaiju-tools.file-edit.real-pi.test.ts` "lands a paced 512 KiB proposal whole" (opt-in,
  `KAIJU_TEST_PACED_512=1`, ~85 s; Pi from `images/sandbox/pi` via `npm ci`). After the fix:
  check at 3.8 s (after 1,831 of 33,319 events), proposal whole at 3.9 s, tool end at 82.6 s, no
  `kaiju.event_dropped`. Before the fix (pacer and client stashed): no check within 60 s
  ("condition not met in time"), as KOBE-946 found.
- **ac-2:** `wire/pacer.test.ts` "control lane (KOBE-953)": ahead of a bulk backlog; "never
  starved by a slow consumer" (100,000 queued bulk frames, 20 control frames each out within one
  frame token); lanes keep their order and share the buckets; byte bucket; `dropTagged`/`reset`
  clear both lanes. `wire/client.pacing.test.ts` "sends a policy check ahead of a long event
  backlog" (real socket, 500 events at 50 frames/s: check among the first 20 frames, events still
  in seq order). Real Pi, always on where Pi is installed: "sends the policy check and the
  proposal ahead of the queued deltas when paced" (32 KiB at 200 frames/s; before the fix the
  check came after all 2,099 events). All red before the fix, green after.
- **#881 review (a):** `tool-frame-gate.test.ts` "closes the connection when the decoded type
  differs from the prefix's" (decoder stubbed to return `file.open` for a `file.edit_propose`
  prefix → closed `protocol_error`, nothing reached, no allowance asked); fails with the
  backstop disabled.
- **#881 review (b):** `gated-frame.test.ts` three tests (release on consume, none for check
  mode, acts once then `replayed`); `tool-frame-gate.test.ts` "gives the allowance back when
  skill.draft_save is refused after it".
- **Checks:** `pnpm verify` green; server `test:db` on `src/sandbox-wire/` 94/94.
- **ac-3 (gate1, coordinator after the deploy):** see below.

### ac-3 on gate1: a 512 KiB proposal gets its check and lands

Run after the lane's deploy (sandbox image rebuilt; a sandbox started before the deploy must be
restarted or reconciled onto the new SandboxTemplate first: server log "team namespaces
reconciled" with failed:0).

1. Sign in as the owner (`creds.env`); new conversation in Team1 with the fastest-streaming model
   whose output limit allows ~140k tokens (note model and its tokens/s).
2. Ask: "Run `python3 -c \"print(('x'*63+'\\n')*8191, end='')\" > /workspace/big.txt`, then
   propose that exact content as a new file `big.txt` with `propose_file_edit` (whole `content`),
   summary `Live 512 KiB check`." (524,224 B.)
3. Expect the proposal card (no "policy check timed out", no "too large", no reset); Accept
   writes it. Note the time from the end of streaming to the card.
4. Postgres (gate1 pg pod): `SELECT octet_length(payload->>'content') FROM run_events WHERE type
= 'file.edit_proposed' ORDER BY created_at DESC LIMIT 1;` → 524224.
5. `kubectl -n kobe-gate1 logs deploy/<server> --since=15m | grep -E
'frame_size|byte_rate|frame_rate|event_dropped'` → empty.
