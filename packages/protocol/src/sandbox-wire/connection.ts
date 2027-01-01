/**
 * Sandbox ↔ server connection contract (D13). Consumers: KOBE-23 (kaiju-sandbox-agent), KOBE-24
 * (server registry and routing), KOBE-36 (kaiju-policy), KOBE-41 (model wiring), KOBE-62 (MCP wiring).
 *
 * Transport
 * - The sandbox dials out; sandboxes accept no inbound connections. One WebSocket per sandbox
 *   process, `wss://<server-internal-host>` + {@link SANDBOX_WS_PATH} (in-cluster TLS or a service-
 *   mesh hop is a deployment concern; the path is the contract).
 * - Auth: the sandbox's session token for audience `kobe.sandbox-wire` (session-token.ts) in
 *   `Authorization: Bearer <token>` on the upgrade request (never in the URL: URLs end up in logs).
 *   Tokens are audience-bound: the Bifrost / MCP-proxy / egress tokens are different tokens and are
 *   rejected here. The server derives (team_id, user_id, sandbox_id) from the token;
 *   `hello.sandbox_id` must equal `sub` or the server closes with `unauthorized`.
 * - Expiry: the server closes a connection with `unauthorized` once its token has expired (plus a
 *   grace), unless the agent renewed it in band first: with hello capability `session_renew` it
 *   sends `session.renew` carrying its fresh token (session-renew-frames.ts, KOBE-483).
 * - Subprotocol: `Sec-WebSocket-Protocol: kobe.sandbox.v1`. Text frames only, one JSON object per
 *   frame, at most {@link SANDBOX_MAX_FRAME_BYTES} UTF-8 bytes. Every frame has `v` and `type`.
 *   The cap is enforced at the WebSocket layer too (e.g. `ws` `maxPayload`, KOBE-23/24) so an
 *   oversize frame is never buffered whole; `decode*Frame` re-checks.
 * - Per-type caps, sandbox → server ({@link SANDBOX_FRAME_MAX_BYTES_BY_TYPE}): only `pi.event` and
 *   `command.result` may use the full 4 MiB, `policy.check` at most 1 MiB (it carries a `write`'s
 *   content as executed), `artifact.put` and `thread.compact_result` at most 1 MiB (artifacts.ts,
 *   threads.ts), `notebook.run` and `file.edit_propose` (KOBE-943) at most 1 MiB, every other frame at most
 *   {@link SANDBOX_SMALL_FRAME_MAX_BYTES}. The
 *   server reads the type from the raw frame before decoding, so **a frame larger than
 *   {@link SANDBOX_SMALL_FRAME_MAX_BYTES} must start with `v` then `type`** — `{"v":1,"type":"…"`,
 *   those two keys first, within the first 64 bytes (insignificant whitespace allowed). A frame
 *   over its type's cap, or a large frame whose type can't be read that way, closes the connection
 *   with `protocol_error`.
 * - Inbound frames are parsed strictly (json-safety.ts): duplicate keys, U+0000 and `__proto__`
 *   keys make a frame malformed. kaiju-sandbox-agent replaces U+0000 in Pi output with U+FFFD.
 *
 * Capabilities: `hello.capabilities` may list `artifacts` ({@link CAPABILITY_ARTIFACTS}, artifacts.ts):
 *   the agent then sends `artifact.put` and the server answers `artifact.result`. The server refuses
 *   `artifact.put` from a connection that did not announce it.
 *   It may also list `files` (`CAPABILITY_FILES`, files.ts, KOBE-147): the agent then registers `share_file`
 *   and, after pushing the file through workspace sync, sends `file.share` (a small frame: no own size
 *   entry in the table above); the server answers `file.share_result` and refuses `file.share` from a
 *   connection that did not announce the capability.
 *   `memory` ({@link CAPABILITY_MEMORY}, memory.ts): `memory.put` / `memory.read` / `memory.show` (KOBE-399) / `memory.result` and
 *   `run.start.memory`; same refusal rule.
 *   `projects` ({@link CAPABILITY_PROJECTS}, projects.ts, KOBE-159): `project.commit` /
 *   `project.commit_result` and `run.start.project`; same refusal rule.
 *   `shared_file_tools` (`CAPABILITY_SHARED_FILE_TOOLS`, shared-file-tools.ts, KOBE-1211):
 *   `shared_files.change` / `shared_files.result` and `run.start.project.saves_directly`.
 *   `attached_folders` (`CAPABILITY_ATTACHED_FOLDERS`, attached-folders.ts, KOBE-1208):
 *   `run.start.folders`; left out (not refused) for agents without it.
 *   `skill_drafts` (`CAPABILITY_SKILL_DRAFTS`, skill-draft-tool.ts, KOBE-442): `skill.draft_save` /
 *   `skill.draft_save_result` (push-then-save, as `file.share`); same refusal rule.
 *   `skill_draft_tools` (`CAPABILITY_SKILL_DRAFT_TOOLS`, skill-draft-agent-tools.ts, KOBE-962):
 *   `skill.draft_tool` / `skill.draft_tool_result` and `run.start.skill_draft_changes`; same
 *   refusal rule.
 *   `agent_draft_tools` (`CAPABILITY_AGENT_DRAFT_TOOLS`, agent-draft-agent-tools.ts, KOBE-1034):
 *   `agent.draft_tool` / `agent.draft_tool_result` and `run.start.agent_draft_changes`
 *   (KOBE-1045); same refusal rule.
 *   `file_edits` (`CAPABILITY_FILE_EDITS`, file-editor.ts, KOBE-462): `file.edit_propose` /
 *   `file.edit_propose_result`, `run.start.viewing`, and `file.open` / `file.open_result`
 *   (`open_file`, file-open.ts, KOBE-484).
 *   `ask_user` (`CAPABILITY_ASK_USER`, ask-user.ts, KOBE-1167): `ask.create` / `ask.create_result`
 *   and `ask.poll` / `ask.poll_result` (sandbox-wire/ask-frames.ts); same refusal rule.
 *   `sync_conflicts` (`CAPABILITY_SYNC_CONFLICTS`, sync-conflicts.ts, KOBE-492): the agent's
 *   `workspace.conflict` frames (a small frame, never answered: one the server will not take is
 *   dropped and logged), the server's `workspace.conflict_note` and `run.start.sync_conflicts`.
 *   `notebooks` (`CAPABILITY_NOTEBOOKS`, notebooks.ts, KOBE-464): the commands `notebook.execute`,
 *   `notebook.interrupt`, `notebook.restart` (never sent to agents without it), the agent's
 *   `notebook.output` frames and `notebook.run` / `notebook.run_result` (`run_python`).
 *   `notebook_start` (`CAPABILITY_NOTEBOOK_START`, KOBE-477): `notebook.restart` with `op: "start"`
 *   (start the kernel, run nothing); never sent to agents without it.
 *   `notebook_inspect` (`CAPABILITY_NOTEBOOK_INSPECT`, notebook-variables.ts, KOBE-803): the
 *   command `notebook.inspect` (a silent variables snapshot) and `notebook.execute`'s
 *   `with_timing` / `with_variables`; never sent to agents without it.
 *   `notebook_complete` (`CAPABILITY_NOTEBOOK_COMPLETE`, notebook-completion.ts, KOBE-808):
 *   `notebook.inspect` with `op: "complete"` or `op: "doc"` (the code editor's kernel completion);
 *   never sent to agents without it.
 *   `mcp` ({@link CAPABILITY_MCP}, mcp-config.ts, KOBE-111): `run.start.mcp`, the run's effective
 *   connectors for Pi's per-session MCP config; dropped (not refused) for agents without it.
 *   `thread_compact` ({@link CAPABILITY_THREAD_COMPACT}, threads.ts, KOBE-212): the server may send
 *   `thread.compact` (Pi `compact`), answered by `thread.compact_result`; never sent to agents without it.
 *   `thread_branch_summary` (`CAPABILITY_THREAD_BRANCH_SUMMARY`, threads.ts, KOBE-548): the server
 *   may send `thread.branch_summary`, answered by `thread.branch_summary_result`; never sent to agents
 *   without it.
 *   `trace_spans` ({@link CAPABILITY_TRACE_SPANS}, trace-frames.ts, KOBE-274): `run.start.trace` /
 *   `thread.compact.trace` (sent only to agents with it) and the agent's `trace.spans` frames (a small
 *   frame). Unlike the others, a `trace.spans` frame the server won't take (no capability, no trace
 *   context for the run, a run of this connection that ended, over the rate) is dropped and counted,
 *   never answered with `error` and never closing the connection; invalid spans inside a valid
 *   envelope are dropped one by one. A run the connection never held is still a `lease_violation`.
 *
 * Leasing (normative)
 * - The server leases each run and thread to exactly one authenticated connection: the one whose
 *   token's (team, user, sandbox) owns the run's thread, and to which the server sent `run.start`
 *   (or listed in `hello.ack`). Every inbound frame's `run_id` / `thread_id` must be leased to the
 *   connection it arrived on, and a `command.result`'s `command_id` must have been issued on that
 *   same connection (ids are not portable across reconnects; the server re-issues).
 * - A lease ends when its run goes terminal. A late frame for an ended run of this connection
 *   (benign race after Stop) gets `error` `run_not_active` and is not executed — a late
 *   `policy.check` is answered with `policy.result` `deny` as well, so kaiju-policy unblocks.
 * - Anything else (a run/thread/command never leased to this connection) is a violation: `error`
 *   `unknown_run` / `unknown_thread`, frame dropped, connection closed with `lease_violation` (a
 *   sandbox naming another sandbox's run is compromised or broken).
 *
 * Delivery and resume
 * - Sandbox → server `pi.event` frames carry `run_id` and an outbound `seq` (per run, from 1,
 *   gapless, assigned by kaiju-sandbox-agent). The agent keeps un-acked frames in memory.
 * - **Durable inbound cursor:** the server keeps the last accepted sandbox seq per run in
 *   **`runs.sandbox_seq`** (integer NOT NULL DEFAULT 0; added by KOBE-23/24). Accepting a
 *   `pi.event` with seq `s` is ONE transaction that starts with the compare-and-set
 *       UPDATE runs SET sandbox_seq = $s WHERE team_id = $t AND id = $r AND sandbox_seq = $s - 1
 *   which must affect exactly one row, then appends the resulting `run_events` / `thread_entries`
 *   rows (zero or more — Pi events and Kaiju events are not 1:1, so `runs.last_seq` cannot stand in
 *   for this cursor), then commits. Zero rows means: `s <= sandbox_seq` → duplicate, drop it (still
 *   `ack`); `s > sandbox_seq + 1` → gap: drop it and send `resend` with
 *   `from_seq = sandbox_seq + 1` on the same live socket (don't wait for a reconnect); the agent
 *   re-sends from there in order and ignores further `resend`s for seqs it already re-sent. After
 *   commit the server sends `ack` (cumulative: "everything up to seq N of run R is durable").
 * - On reconnect `hello.runs` lists the agent's live runs and their highest sent seq; `hello.ack`
 *   returns `durable_seq` = `runs.sandbox_seq` per run; the agent re-sends everything after it. Runs the server does
 *   not list are aborted by the agent. Runs the agent does not list (Pi or agent restarted) are
 *   interrupted by the server (D14: never auto-retried).
 * - Server → sandbox commands are idempotent by `command_id`; the agent remembers recent ids and
 *   ignores duplicates. Every command gets exactly one `command.result` (`thread.compact`: exactly
 *   one `thread.compact_result` instead; `thread.branch_summary`: one `thread.branch_summary_result`).
 * - Outbound `seq` is NOT the Kaiju Event Stream `seq`; the server assigns that when it writes
 *   `run_events`.
 */

export const SANDBOX_WIRE_VERSION = 1;
export const SANDBOX_WS_PATH = "/v1/sandbox/connect";
export const SANDBOX_WS_SUBPROTOCOL = "kobe.sandbox.v1";

/** SPECULATIVE limits: tune in KOBE-23/24; changing them is not a wire break. */
export const SANDBOX_MAX_FRAME_BYTES = 4 * 1024 * 1024;
/** Cap for any sandbox → server frame type not listed in {@link SANDBOX_FRAME_MAX_BYTES_BY_TYPE}. */
export const SANDBOX_SMALL_FRAME_MAX_BYTES = 256 * 1024;
/** Sandbox → server frame types allowed above {@link SANDBOX_SMALL_FRAME_MAX_BYTES}. */
export const SANDBOX_FRAME_MAX_BYTES_BY_TYPE = {
  "pi.event": SANDBOX_MAX_FRAME_BYTES,
  "command.result": SANDBOX_MAX_FRAME_BYTES,
  "policy.check": 1024 * 1024,
  "artifact.put": 1024 * 1024, // KOBE-127: up to 512 KiB of content plus JSON escaping
  "thread.compact_result": 1024 * 1024, // KOBE-212: up to 256 KiB of summary plus JSON escaping
  "notebook.run": 1024 * 1024, // KOBE-464: up to 256 KiB of code plus JSON escaping
  "file.edit_propose": 1024 * 1024, // KOBE-943: up to 512 KiB of content plus JSON escaping
  "skill.draft_tool": 1024 * 1024, // KOBE-962: an edit_skill_draft call, as its policy.check
  "agent.draft_tool": 1024 * 1024, // KOBE-1034: an edit_agent_draft call (a 64 KiB prompt, patches)
} as const;
/**
 * The agent's outbound send pace per connection (KOBE-429): a frame and a byte token bucket the
 * agent holds every frame to, replays after a reconnect included. Kept below the server's
 * per-connection limits (server `WIRE_DEFAULTS` frame/byte rate and burst, which close the
 * connection when exceeded), with headroom for frames that arrive bunched. The byte burst fits one
 * largest frame. Not a wire break to change, as long as it stays under the server's limits.
 */
export const SANDBOX_SEND_PACE = {
  framesPerSec: 400,
  frameBurst: 1_000,
  bytesPerSec: 3 * 1024 * 1024,
  byteBurst: SANDBOX_MAX_FRAME_BYTES,
} as const;
export const SANDBOX_HELLO_TIMEOUT_MS = 10_000;
export const SANDBOX_HEARTBEAT_INTERVAL_MS = 15_000;
export const SANDBOX_HEARTBEAT_TIMEOUT_MS = 45_000;

/** WebSocket close codes (4000–4999 is the application range). */
export const SANDBOX_CLOSE_CODES = {
  unauthorized: 4001,
  unsupported_version: 4002,
  replaced: 4003,
  sandbox_destroyed: 4004,
  hello_timeout: 4005,
  protocol_error: 4006,
  lease_violation: 4007,
  heartbeat_timeout: 4008,
  hibernating: 4009,
} as const;
export type SandboxCloseReason = keyof typeof SANDBOX_CLOSE_CODES;

/** `error` frame codes. */
export const SANDBOX_ERROR_CODES = [
  "malformed_frame",
  "unknown_type",
  "unknown_thread",
  "unknown_run",
  "run_not_active", // the run ended; late frames for it are answered with this, not executed
  "pi_unavailable", // Pi process could not start or exited
  "pi_rejected", // Pi answered success:false
  "model_not_configured", // run.start named no gateway model for a sandbox with model access (KOBE-41)
  "runtime_tampered", // another process changed a Pi's private runtime dir; that Pi was stopped (KOBE-41)
  "frame_too_large",
  "kernel_unavailable", // no notebook kernel could be started for the thread (KOBE-464)
  "internal",
] as const;
export type SandboxErrorCode = (typeof SANDBOX_ERROR_CODES)[number];
