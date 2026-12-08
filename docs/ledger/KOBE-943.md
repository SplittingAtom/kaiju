# KOBE-943: propose_file_edit: raise the content limit from 128 KiB to 512 KiB

- **Status:** in review (PR #868)
- **Branch / worktree:** `kobe-943-file-edit-512k` in `../Kaiju-wt943`
- **Depends on:** none (Chris 2026-12-08: 512 KiB, whole content and edits)

## Plan

Raise `FILE_EDIT_CONTENT_MAX_BYTES` (protocol and the sandbox-agent copy, pinned equal by
`file-edit-tool.test.ts`), then follow one proposal from Pi to the browser and raise only the caps
that a 512 KiB proposal (plus JSON escaping) would hit.

## Decisions

- **Two caps were too small, both raised for this one type only** (all other frames/events keep
  their bound):
  - Wire frame `file.edit_propose` had no own entry, so it was a small frame (256 KiB): a 512 KiB
    proposal would have closed the sandbox connection (`frame_size`). Now 1 MiB in
    `SANDBOX_FRAME_MAX_BYTES_BY_TYPE`, the same as `artifact.put` (512 KiB + escaping), and the
    server's `frameMaxBytes.fileEditPropose`. It is the same bound as the `policy.check` frame
    that carries the same input first.
  - Run event `file.edit_proposed` was bound by the global 256 KiB `EVENT_PAYLOAD_MAX_BYTES`.
    New `EVENT_PAYLOAD_MAX_BYTES_BY_TYPE` / `eventPayloadMaxBytes(type)` in `events.ts`, with one
    entry: `FILE_EDIT_EVENT_PAYLOAD_MAX_BYTES` = 2 × 512 KiB + 64 KiB = 1088 KiB (content all
    newlines/quotes/backslashes still fits; content of control characters, 6 bytes each, is
    refused `too_large` as before). `parseEventPayload`, `appendRunEvents` (error message) and
    `proposeFileEdit` use it.
- **Abuse bounds sized for 512 KiB:** the byte rate (4 MiB/s, burst 8 MiB) and
  `MAX_BUFFERED_BYTES` (32 MiB) are unchanged and fit a 1 MiB frame. (My first version claimed an
  in-flight cap of 4 for proposals; there was none: fixed below.)

## Security review fixes (coordinator's Opus review of #868)

1. HIGH proposals list: `GET /v1/threads/{id}/file-edit-proposals` now keeps to
   `FILE_EDIT_PROPOSALS_MAX_BYTES` (16 MiB): sizes (`octet_length(payload::text)` of the newest 200) first, then only the payloads that fit, newest always; older ones counted in a new optional
   `omitted` field. The web shares one in-flight request per thread among cards
   (`createChatApi` `proposalReads`), and a card left out says so (`OMITTED_NOTE`; member guide
   `files/file-editor.md`). Chose a budget over metadata-only + per-proposal fetch: chained
   proposals (HI10) need the listed contents, and the budget bounds memory the same way.
2. MEDIUM in-flight: `file.edit_propose` now has its own slot counter (`inFlight.fileEdits`,
   gate max = `maxPendingArtifactPuts` = 4); more are answered `storage_failed` ("Too many edits
   are being proposed at once"). `act` returns its promise so the slot frees on the answer.
3. MEDIUM run bytes: a proposal's payload bytes are added to `runs.sandbox_bytes` with a
   conditional UPDATE against `runMaxBytes` (as `run-prompt.ts` does); over: `storage_failed`.
4. MEDIUM card diff: `displayRows` renders at most 2,000 rows; past that it folds unchanged runs to
   3 context lines, then ends with "N more lines not shown". Small diffs render as before.
5. CHECK pi.event: Pi's `message_update` is delta-only (verified in `docs/ledger/contracts.md`),
   so the content streams as small deltas; the events carrying the whole call (`toolcall_end`,
   `message_end`, `tool_execution_start`) are about 1.1 MiB at most, under the 4 MiB `pi.event`
   frame cap. Pi events are not stored as run events: `tool.call` omits inputs over 64 KiB and
   `entry.committed` omits entries over 64 KiB (kept in `thread_entries`), so no 256 KiB event
   cap applies. Evidence: real-Pi test `kaiju-tools.file-edit.real-pi.test.ts` "sends a 512 KiB
   proposal whole" (no `kaiju.event_dropped`, largest frame between 512 KiB and 4 MiB).

- LOW follow-up (pre-existing, no change): a frame with a duplicate `type` key; to be filed.
- `frameSizeProblem` (sandbox-agent) now also measures the `file.edit_propose` frame, so a
  proposal whose JSON would exceed 1 MiB fails the tool call ("too large to send") instead of
  closing the connection.
- Error for 512 KiB + 1 byte unchanged: the tool says `invalid input: expected …`; the protocol
  schema says `content too large` / `edits too large`; a raw over-limit frame gets
  `malformed_frame` and the connection stays; an edit list whose result is over gets `too_large`
  with the same message.

## Caps checked (value; changed?)

| Cap                                         | Where                                                       | Value                     | 512 KiB proposal                         |
| ------------------------------------------- | ----------------------------------------------------------- | ------------------------- | ---------------------------------------- |
| `FILE_EDIT_CONTENT_MAX_BYTES`               | `packages/protocol/src/file-editor.ts:31`                   | 128 → **512 KiB**         | changed                                  |
| copy in sandbox-agent                       | `services/sandbox-agent/src/kaiju-tools/protocol.ts:114`    | 128 → **512 KiB**         | changed (test pins equal)                |
| `file.edit_proposed` event payload          | `packages/protocol/src/file-editor.ts:38`, `events.ts:567`  | 256 → **1088 KiB**        | changed (this type only)                 |
| `EVENT_PAYLOAD_MAX_BYTES` (all other types) | `packages/protocol/src/events.ts:125`                       | 256 KiB                   | unchanged                                |
| server too_large check                      | `services/server/src/sandbox-wire/file-edit-propose.ts:183` | uses the 1088 KiB bound   | changed                                  |
| edits result check                          | `services/server/src/sandbox-wire/file-edit-propose.ts:249` | content max               | follows the constant                     |
| `file.edit_propose` frame                   | `packages/protocol/src/sandbox-wire/connection.ts:134`      | 256 KiB → **1 MiB**       | changed                                  |
| server frame check                          | `services/server/src/sandbox-wire/connection-limits.ts:73`  | 1 MiB                     | changed (new branch)                     |
| `policy.check` frame                        | `packages/protocol/src/sandbox-wire/connection.ts:130`      | 1 MiB                     | fits; unchanged                          |
| WS `maxPayload`, server                     | `services/server/src/sandbox-wire/gateway.ts:90`            | 4 MiB                     | fits; unchanged                          |
| WS `maxPayload`, sandbox-agent              | `services/sandbox-agent/src/wire/client.ts:226`             | 4 MiB                     | fits; unchanged                          |
| tool pre-send frame check                   | `services/sandbox-agent/src/kaiju-tools/protocol.ts:148`    | 1 MiB                     | now also for `file.edit_propose`         |
| kaiju-policy request line                   | `services/sandbox-agent/src/kaiju-policy/protocol.ts:35`    | 1 MiB − 4 KiB             | fits; unchanged                          |
| kaiju-tools channel line                    | `services/sandbox-agent/src/tools/channel.ts:26`            | 1 MiB                     | fits; unchanged                          |
| Pi RPC line                                 | `services/sandbox-agent/src/pi/pi-process.ts:26`            | 32 MiB                    | fits                                     |
| agent outbox                                | `services/sandbox-agent/src/config.ts:133`                  | 64 MiB                    | fits                                     |
| `pi.event` / `command.result` frame         | `connection.ts:123`                                         | 4 MiB                     | fits (assistant message with the call)   |
| server byte rate / burst                    | `services/server/src/sandbox-wire/constants.ts:146-147`     | 4 MiB/s, 8 MiB            | fits                                     |
| proposals in flight per connection          | `file-edit-propose.ts` `inFlight`, `constants.ts:159`       | none → **4**              | changed (review fix 2)                   |
| run byte budget                             | `file-edit-propose.ts`, `constants.ts:162`                  | not counted → counted     | changed (review fix 3)                   |
| `MAX_BUFFERED_BYTES`                        | `connection-limits.ts:6`                                    | 32 MiB                    | unchanged                                |
| run queue / run bytes                       | `constants.ts:141`, `:162`                                  | 16 MiB / 256 MiB          | fits                                     |
| `tool.call` input in the event              | `events.ts:126`                                             | 64 KiB, then omitted      | unchanged (proposal read from its event) |
| `entry.committed` payload                   | `events.ts:127`                                             | 64 KiB, then not streamed | unchanged                                |
| session.restore part                        | `constants.ts:209`                                          | 2 MiB                     | fits                                     |
| event page                                  | `services/server/src/event-stream/read.ts:14`               | 1 MiB, first row always   | fits (a page holds at least one event)   |
| LISTEN/NOTIFY                               | `event-stream/notify.ts`                                    | hints only                | n/a                                      |
| SSE to browser                              | `event-stream/stream.ts`, `apps/web/lib/chat/stream.ts`     | no per-event cap          | fits                                     |
| proposal base read (server / web)           | `file-edit-bases.ts:12`, `proposal-review.tsx:216`          | 1 MiB                     | fits                                     |
| HTML proposal frame                         | `services/server/src/routes/workspace-frame.ts:21`          | 1 MiB                     | fits                                     |
| editor text read                            | `apps/web/lib/files/preview.ts:14`                          | 1 MB                      | fits                                     |
| card line diff                              | `apps/web/lib/files/line-diff.ts:12`                        | 4 M LCS cells, fallback   | cost bounded, unchanged                  |
| Diffs tab (`@codemirror/merge`)             | `apps/web/components/files/code-editor.tsx` (default)       | `scanLimit` 500           | cost bounded, unchanged                  |
| proposals list                              | `services/server/src/routes/thread-file-edits.ts`           | 200 → 200 and **16 MiB**  | changed (review fix 1)                   |
| card diff rows                              | `apps/web/lib/files/line-diff.ts` `DIFF_RENDER_MAX_ROWS`    | none → **2,000**          | changed (review fix 4)                   |

## Open questions (for Chris or the coordinator)

- None: the list budget and the pi.event path are settled in the review fixes.

## Evidence (acceptance criteria → test or command output)

- **ac-1** `packages/protocol/src/file-editor.test.ts` "512 KiB proposals (KOBE-943)" (schema,
  event, frame); `services/sandbox-agent/src/kaiju-tools/file-edit-tool.test.ts` (tool sends
  512 KiB content and edits, refuses +1 and over-frame JSON);
  `services/server/src/files/file-edit-propose.db.test.ts` "512 KiB proposals (KOBE-943)" (whole
  content and edit-list result of exactly 512 KiB recorded end to end over the wire; +1 byte
  refused, connection kept). The DB tests failed before the server change (frame closed).
- **ac-2** table above.
- **ac-3** `docs/guide/for-agents/working-in-a-sandbox.md` (both places); also
  `docs/file-editing.md` limits table and `docs/specs/file-editor.md`. No member-facing page
  states the limit.
