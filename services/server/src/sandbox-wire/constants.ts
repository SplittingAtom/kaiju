import type { SandboxCommandKind } from "@kaiju/db";
import {
  MAX_RUN_TOKEN_TTL_SECONDS,
  EVENT_ENTRY_PAYLOAD_MAX_BYTES,
  EVENT_TOOL_INPUT_MAX_BYTES,
} from "@kaiju/protocol";
import {
  SANDBOX_HEARTBEAT_INTERVAL_MS,
  SANDBOX_HEARTBEAT_TIMEOUT_MS,
  SANDBOX_HELLO_TIMEOUT_MS,
  SANDBOX_FRAME_MAX_BYTES_BY_TYPE,
  SANDBOX_MAX_FRAME_BYTES,
  SANDBOX_SMALL_FRAME_MAX_BYTES,
} from "@kaiju/protocol/sandbox-wire";

/**
 * Run token lifetime (KOBE-118). Runs have no wall-clock limit (a run may wait for approvals up to
 * their TTL, and steps can be long), so a short TTL would kill healthy runs mid-flight; the token
 * is revoked at run end and the gateway also requires the run to be active, so the TTL only bounds
 * a token whose revocation was somehow missed. Hence the contract maximum, 24 h.
 */
export const RUN_TOKEN_TTL_SECONDS = MAX_RUN_TOKEN_TTL_SECONDS;

/** NOTIFY channel of the sandbox wire (ids only: any session may LISTEN on any channel). */
export const SANDBOX_CHANNEL = "kobe_sandbox";

/** Timings and limits; every one is overridable through `SandboxWireOptions.tuning` (tests). */
export interface WireTuning {
  readonly helloTimeoutMs: number;
  readonly heartbeatIntervalMs: number;
  readonly heartbeatTimeoutMs: number;
  /** How often a connection re-checks token liveness, user and membership. */
  readonly revalidateMs: number;
  /** `sandbox_connections.last_seen_at` refresh interval. */
  readonly touchMs: number;
  /** Open connections are closed this long after their session token's `exp`. */
  readonly tokenExpiryGraceMs: number;
  /**
   * A connection row not touched for this long belongs to a dead replica. Many touch intervals:
   * a replica that is merely slow to write must not get a healthy sandbox's runs interrupted.
   */
  readonly staleConnectionMs: number;
  /** Active runs of a sandbox gone this long are interrupted (D14); a reconnect within it resumes. */
  readonly lostGraceMs: number;
  /** Lost-sandbox sweep and command expiry interval (jittered). */
  readonly sweepMs: number;
  /** Delta coalescing window per run before a write (KOBE-29: one event per 50–100 ms). */
  readonly batchWindowMs: number;
  /** Most `pi.event` frames accepted in one transaction. */
  readonly batchMaxFrames: number;
  /**
   * Bytes of `pi.event` frames one run may hold in memory; past it new frames are dropped and
   * fetched again with `resend` once the queue drains (backpressure without pausing the socket).
   */
  readonly runQueueMaxBytes: number;
  /** WebSocket upgrade attempts per remote address (token bucket): burst and refill per second. */
  readonly upgradeBurst: number;
  readonly upgradeRatePerSec: number;
  /** Inbound frames per second per connection (token bucket) and the burst. */
  readonly frameRatePerSec: number;
  readonly frameBurst: number;
  /**
   * Inbound bytes per second per connection (token bucket, charged before a frame is decoded) and
   * the burst (at least one maximum frame). Decoding costs CPU per byte, garbage included.
   */
  readonly byteRatePerSec: number;
  readonly byteBurst: number;
  /** Largest frame, by type, accepted for decoding (checked on the raw bytes first). */
  /** Concurrent `artifact.put` per connection; more are answered `storage_failed` (busy). */
  readonly maxPendingArtifactPuts: number;
  readonly frameMaxBytes: {
    /** `pi.event`, `command.result`: up to the protocol cap (4 MiB). */
    readonly bulk: number;
    /** `policy.check`: carries a tool input as executed (a `write` can be large). */
    readonly policyCheck: number;
    /** `artifact.put` (KOBE-129): an artifact's content, at most 512 KiB plus JSON escaping. */
    readonly artifactPut: number;
    /** `thread.compact_result` (KOBE-213): a summary of at most 256 KiB UTF-8, escaped. */
    readonly compactResult: number;
    /** `notebook.run` (KOBE-464): `run_python` code of at most 256 KiB, escaped. */
    readonly notebookRun: number;
    /** `file.edit_propose` (KOBE-943): a proposal of at most 512 KiB of content, escaped. */
    readonly fileEditPropose: number;
    /** `skill.draft_tool` (KOBE-962): an `edit_skill_draft` call, capped like its `policy.check`. */
    readonly skillDraftTool: number;
    /** `agent.draft_tool` (KOBE-1034): an `edit_agent_draft` call, capped like its `policy.check`. */
    readonly agentDraftTool: number;
    /** Everything else (`hello`, `ping`, `pi.ui_request`, …). */
    readonly small: number;
  };
  /**
   * Storage caps a sandbox can't exceed (enforced in the cursor transaction): events and bytes
   * (events + mirrored entries) per run, entries per thread. A run at its cap fails
   * (`run_too_large` / `thread_too_large`) and is stopped in the sandbox.
   */
  readonly runMaxEvents: number;
  /** Lifetime of a run token (KOBE-118): a backstop; the token is revoked when the run ends. */
  readonly runTokenTtlSeconds: number;
  readonly runMaxBytes: number;
  readonly threadMaxEntries: number;
  /** `policy.denied` events per run: burst and refill per minute (the deny itself always stands). */
  readonly deniedEventBurst: number;
  readonly deniedEventsPerMinute: number;
  /** Concurrent `policy.check`s per connection; beyond it, checks are denied. */
  readonly maxPendingPolicyChecks: number;
  /** Consecutive failed ingest writes before the connection is dropped. */
  readonly maxIngestFailures: number;
  /** Deadline of the wire's own commands (`get_entries`, `session.restore` parts). */
  readonly internalCommandTimeoutMs: number;
  /**
   * Transient wake failures (KOBE-25) are retried with jittered exponential backoff from
   * `wakeRetryBaseMs` while the command waits, for at most `wakeRetryBudgetMs` (and never past
   * the command's deadline); then the command fails `sandbox_unavailable`.
   */
  readonly wakeRetryBaseMs: number;
  readonly wakeRetryBudgetMs: number;
  /** Results are polled this often while waiting (hints may be lost). */
  readonly resultPollMs: number;
  /** Listener reconnect backoff bounds. */
  readonly reconnectMinMs: number;
  readonly reconnectMaxMs: number;
  /** Default command deadlines by kind. */
  /** One per command kind: a new kind in `SANDBOX_COMMAND_KINDS` must get its own here. */
  readonly commandTimeoutMs: Readonly<Record<SandboxCommandKind, number>>;
}

/**
 * How much longer than its own timeout a `notebook.execute` may take (KOBE-464, NB8): waking the
 * sandbox, starting a kernel (up to 60 s), the timeout's grace and the answer.
 */
export const NOTEBOOK_COMMAND_MARGIN_MS = 180_000;

export const WIRE_DEFAULTS: WireTuning = {
  helloTimeoutMs: SANDBOX_HELLO_TIMEOUT_MS,
  heartbeatIntervalMs: SANDBOX_HEARTBEAT_INTERVAL_MS,
  heartbeatTimeoutMs: SANDBOX_HEARTBEAT_TIMEOUT_MS,
  revalidateMs: 60_000,
  touchMs: 15_000,
  staleConnectionMs: 180_000,
  tokenExpiryGraceMs: 60_000,
  lostGraceMs: 30_000,
  sweepMs: 10_000,
  batchWindowMs: 75,
  batchMaxFrames: 50,
  runQueueMaxBytes: 16 * 1024 * 1024,
  upgradeBurst: 20,
  upgradeRatePerSec: 2,
  frameRatePerSec: 500,
  frameBurst: 2_000,
  byteRatePerSec: 4 * 1024 * 1024,
  byteBurst: 8 * 1024 * 1024,
  frameMaxBytes: {
    bulk: SANDBOX_MAX_FRAME_BYTES,
    policyCheck: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["policy.check"],
    artifactPut: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["artifact.put"],
    compactResult: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["thread.compact_result"],
    notebookRun: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["notebook.run"],
    fileEditPropose: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["file.edit_propose"],
    skillDraftTool: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["skill.draft_tool"],
    agentDraftTool: SANDBOX_FRAME_MAX_BYTES_BY_TYPE["agent.draft_tool"],
    small: SANDBOX_SMALL_FRAME_MAX_BYTES,
  },
  maxPendingPolicyChecks: 16,
  /** `artifact.put` frames being stored at once per connection (each holds up to 512 KiB). */
  maxPendingArtifactPuts: 4,
  runMaxEvents: 100_000,
  runTokenTtlSeconds: RUN_TOKEN_TTL_SECONDS,
  runMaxBytes: 256 * 1024 * 1024,
  threadMaxEntries: 50_000,
  deniedEventBurst: 20,
  deniedEventsPerMinute: 30,
  maxIngestFailures: 5,
  resultPollMs: 2_000,
  wakeRetryBaseMs: 1_000,
  wakeRetryBudgetMs: 90_000,
  internalCommandTimeoutMs: 60_000,
  reconnectMinMs: 250,
  reconnectMaxMs: 10_000,
  commandTimeoutMs: {
    // Includes entry sync / session restore and waiting for a sandbox to (re)connect.
    "run.start": 120_000,
    "run.steer": 30_000,
    // The agent answers run.stop once the run has ended on the Pi side (after_step: next turn_end).
    "run.stop": 600_000,
    "pi.command": 60_000,
    // KOBE-213: Pi's compact is a slow command (10 min in the agent), plus waking the sandbox.
    "thread.compact": 720_000,
    // KOBE-548: the branch summary is a slow command too (compaction's 10 min).
    "thread.branch_summary": 720_000,
    // KOBE-325: a case's fixtures (≤ 20 files) in; the after-snapshot (≤ 10 walks) out.
    "eval.prepare": 120_000,
    "eval.snapshot": 120_000,
    // KOBE-326: the matched outputs for the judge (≤ 100 files, ≤ 1 MiB).
    "eval.read": 60_000,
    // KOBE-464: a cell's longest timeout plus waking the sandbox and starting a kernel; callers
    // pass the execution's own timeout plus that margin.
    "notebook.execute": 3_600_000 + NOTEBOOK_COMMAND_MARGIN_MS,
    "notebook.interrupt": 30_000,
    "notebook.restart": 60_000,
    // KOBE-470: the latest model call's context; the session may need restoring and the agent
    // reads at most a few MiB (the sandbox is already connected: the route wakes it first).
    "thread.context": 120_000,
    // KOBE-803: a variables snapshot (at most 15 s in the agent); the sandbox is never woken for it.
    "notebook.inspect": 20_000,
  } satisfies Record<SandboxCommandKind, number>,
};

/** Largest preview of a tool result kept in `tool.result` (the event payload cap is 256 KiB). */
export const TOOL_PREVIEW_MAX_CHARS = 16_384;
/** Largest tool input copied into `tool.call` (bigger inputs are summarised; protocol bound). */
export const TOOL_INPUT_MAX_BYTES = EVENT_TOOL_INPUT_MAX_BYTES;
/** Largest entry payload copied into `entry.committed` (larger ones are stored, not streamed). */
export const ENTRY_EVENT_PAYLOAD_MAX_BYTES = EVENT_ENTRY_PAYLOAD_MAX_BYTES;
/** session.restore part size budget (the frame cap is 4 MiB). */
export const RESTORE_PART_MAX_BYTES = 2 * 1024 * 1024;
/** Bounded memory of answered `pi.ui_request` ids per connection (dedupe of re-sent dialogs). */
export const UI_DEDUPE_MAX = 1_024;
