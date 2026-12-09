# KOBE-946: Follow-ups from the KOBE-943 security review

- **Status:** in review (PR #TBD)
- **Branch / worktree:** `kobe-946-file-edit-followups` in `../Kaiju-wt946`
- **Depends on:** KOBE-943 (#868, merged)

## Plan

1. Busy refusal must not burn a single-use allowance (gate, `gated-frame.ts`).
2. A frame sized by its prefix's `type` must decode as that type (`connection.ts`).
3. Live check of a paced 512 KiB proposal on gate1 (coordinator, after the lane's deploy).

## Decisions

- **ac-1, give the allowance back** rather than reorder the gate. Checking the in-flight cap before
  the allowance would answer a not-allowed or replayed frame `busy` and skip its security log; so
  the gate keeps its order and, when a `consume` kind is refused `busy`, calls the new
  `AllowedArtifactCalls.release(runId, toolCallId)` in the same synchronous step (no other frame
  can run between the consume and the release). `release` only clears `used` on an existing
  entry, never creates one. Applies to every capped `consume` kind (today `file.edit_propose`;
  `check` kinds are unchanged). Steps 4 → 6 of the gate's doc comment say so.
- **ac-2, found already refused by the decoder:** `decodeSandboxFrame` uses `parseJsonStrict`,
  which rejects any duplicate key (compared after unescaping, so `"type"` counts too) as
  `malformed_frame` before dispatch. The review's "pre-existing" gap does not reach dispatch today;
  a test now pins it at the connection. Defence in depth added anyway: after decoding, the
  connection compares the type with the one the size check read from the prefix
  (`prefixTypeMatches`, `connection-limits.ts`) and closes the connection with `frame_size`
  ("frame type differs from its prefix") on a mismatch; only a hostile agent can produce one.
- **Docs:** no guide change. The member never sees `busy` (the agent does: "Too many edits are
  being proposed at once. Try again.", unchanged text, now true for the same call), and the frame
  rule concerns only hostile sandboxes. `docs/guide/for-agents` does not describe either.

## Open questions (for Chris or the coordinator)

- **Paced 512 KiB fails when the model streams faster than the pace (ac-3 finding).** Any tool
  call is affected once its deltas build a backlog > 60 s at 400 frames/s (~24,000 deltas, about
  380 KiB of input from a model that streams faster than 400 deltas/s). A real model at
  50–200 tokens/s does not build the backlog, so gate1 may pass; a fast provider would not.
  Candidate fixes for a new ticket (sandbox-agent): coalesce queued `toolcall_delta`/`text_delta`
  `message_update`s of a run while the pacer is backlogged, or send `policy.check` ahead of
  queued `pi.event`s (check the server does not rely on that order), or start the 60 s timer when
  the frame leaves the pacer. File it?

## Evidence (acceptance criteria → test or command output)

- **ac-1:** `services/server/src/sandbox-wire/gated-frame.test.ts` "gives a consumed allowance
  back when it refuses busy", "releases nothing for a check-mode kind refused busy", "lets the same
  call through once a busy slot frees, with a real allowance" (busy → retry acts → third send is
  `replayed`); `tool-frame-gate.test.ts` "gives the allowance back when file.edit_propose is
  refused busy" (full connection, `release` called with the busy call's id);
  `artifacts/allowed.test.ts` "release() gives a consumed allowance back, once". Red before the
  fix, green after.
- **ac-2:** `tool-frame-gate.test.ts` "refuses a frame whose later duplicate type key differs from
  its prefix" (`file.edit_propose` prefix + trailing `"type":"file.open"` → `malformed_frame`,
  nothing reached, no allowance asked); `connection-limits.test.ts` (the prefix check).
- **ac-3 (local, paced, real Pi 1.6.1 + faux model; test edited locally, not committed):** paced
  (`SANDBOX_SEND_PACE`) proposals of 16 / 64 / 128 / 256 KiB arrive whole in 2.4 / 9.8 / 20 / 41 s
  (about 1,070 / 4,180 / 8,320 / 16,650 `pi.event` frames, ~420 B each, i.e. the 400 frames/s
  pace). **512 KiB fails, twice:** ~33,000 frames, the last delta arrives at ~85 s, then the run
  settles with **no `policy.check` ever sent**. Likely cause: the faux model streams the whole
  call in a few seconds, the pacer is FIFO, so the `policy.check` queues behind ~80 s of deltas;
  the policy extension's `FIRST_REPLY_TIMEOUT_MS` (60 s) blocks the call first. Not fixed here
  (sandbox-agent design: see open questions).
- **ac-3 (gate1, coordinator after the deploy):** see below.

### ac-3 on gate1: a paced 512 KiB proposal arrives whole

The sandbox paces its frames (`SANDBOX_SEND_PACE`: 400 frames/s, 3 MiB/s); a real model streams
the call as deltas, so this checks the paced path end to end. A model will not write 512 KiB in
one reply, so the content is made in the sandbox and the agent is told to propose it verbatim:

1. Sign in as the owner (`creds.env`), new conversation in Team1 with a model whose output limit
   allows about 140k tokens (or the largest available; then use the largest size it can emit and
   note it).
2. Ask: "Run `python3 -c \"print(('x'*63+'\\n')*8191, end='')\" > /workspace/big.txt`, then
   propose that exact content as a new file `big.txt` with `propose_file_edit` (whole `content`),
   summary `Live 512 KiB check`." (8191 × 64 B = 524,224 B, just under 512 KiB.)
3. Expect: the proposal card appears (no "too large", no connection reset), diff shows the long
   file folded ("N more lines not shown"); Accept writes it.
4. Check in Postgres (gate1 pg pod, as admin):
   `SELECT octet_length(payload->>'content') FROM run_events WHERE type = 'file.edit_proposed'
   ORDER BY created_at DESC LIMIT 1;` → 524224; and the server log has no `frame_size`,
   `byte_rate` or `kaiju.event_dropped` for that sandbox:
   `kubectl -n kobe-gate1 logs deploy/<server deployment> --since=15m | grep -E 'frame_size|byte_rate|event_dropped'`
   → empty.
5. If the tool instead fails with "policy check timed out", that is the pacing finding under Open
   questions (deltas queued > 60 s ahead of the `policy.check`); note the model and elapsed time.
6. Busy (ac-1) live is optional: it needs five proposals in flight on one connection at once,
   which a model does not do; the unit and connection tests cover it.
