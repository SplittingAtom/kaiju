import { sql, withTeam, type KaijuDb, type SandboxCommandKind } from "@kaiju/db";
import { formatTraceparent, runTraceId } from "@kaiju/protocol";
import {
  idAttributes,
  runParentContext,
  sessionAttributes,
  telemetryState,
  trace,
  withSpan,
  type Span,
} from "@kaiju/telemetry";
import type { Logger } from "pino";
import type { SandboxBus } from "./bus.js";
import {
  completeCommand,
  enqueueCommand,
  expireCommand,
  liveConnection,
  takeResult,
} from "./commands.js";
import type { WireTuning } from "./constants.js";
import type { ConnectionRegistry } from "./registry.js";
import { targetForThread } from "./slots.js";
import {
  COMMAND_FAILURES,
  SandboxWakeError,
  startsRun,
  type CommandOutcome,
  type SandboxRouter,
  type SandboxTarget,
  type SandboxWaker,
  type SendOptions,
} from "./types.js";

interface Waiter {
  readonly teamId: string;
  check(): void;
  /** Shutdown (KOBE-1176): stop waiting now; the command row stays for whoever delivers it. */
  abandon(outcome: CommandOutcome): void;
}

/** What a command still waiting at shutdown resolves with (also a send after close). */
const SHUTTING_DOWN: CommandOutcome = {
  ok: false,
  error: { code: "unavailable", message: "the server is shutting down" },
};

/**
 * The routing API (`SandboxRouter`). Works on every replica: a command is a `sandbox_commands`
 * row plus a `cmd` hint to the replica holding the sandbox's socket (or a wake when there is
 * none: KOBE-25); the result comes back as the row's outcome plus a `res` hint, with polling as
 * the safety net for lost hints. A command never waits past its deadline.
 */
export class CommandRouter implements SandboxRouter {
  readonly #db: KaijuDb;
  readonly #bus: SandboxBus;
  readonly #tuning: WireTuning;
  readonly #replicaId: string;
  readonly #registry: ConnectionRegistry;
  readonly #waker: SandboxWaker;
  readonly #log: Logger;
  readonly #waiters = new Map<string, Waiter>();
  /** Add a run trace context to start commands (KOBE-274): tracing is on. */
  readonly #traceRuns: () => boolean;
  #closed = false;

  constructor(options: {
    db: KaijuDb;
    bus: SandboxBus;
    tuning: WireTuning;
    replicaId: string;
    registry: ConnectionRegistry;
    waker: SandboxWaker;
    log: Logger;
    /** Whether runs are traced now (KOBE-643: follows the tracing setting in force). */
    traceRuns?: boolean | (() => boolean);
  }) {
    this.#db = options.db;
    this.#bus = options.bus;
    this.#tuning = options.tuning;
    this.#replicaId = options.replicaId;
    this.#registry = options.registry;
    this.#waker = options.waker;
    this.#log = options.log;
    const traceRuns = options.traceRuns ?? false;
    this.#traceRuns = typeof traceRuns === "function" ? traceRuns : () => traceRuns;
  }

  get waiting(): number {
    return this.#waiters.size;
  }

  /** A `res` hint (or a local completion) for a command requested here. */
  onResult(commandId: string): void {
    this.#waiters.get(commandId)?.check();
  }

  /** Hints may have been missed: every waiter re-reads. */
  resync(): void {
    for (const w of this.#waiters.values()) w.check();
  }

  /**
   * No new commands, and every command still waiting here stops waiting now with `unavailable`
   * (KOBE-1176): a run start waiting for its sandbox would otherwise hold shutdown until its
   * deadline. The command rows stay as they are, as when a replica dies: whichever replica holds
   * the sandbox's socket delivers them, and the sweeps expire the rest (a lost start is re-sent).
   */
  close(): void {
    this.#closed = true;
    for (const w of [...this.#waiters.values()]) w.abandon(SHUTTING_DOWN);
  }

  startRun(
    target: SandboxTarget,
    run: Parameters<SandboxRouter["startRun"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "run.start", run.threadId, run.runId, options, {
      run_id: run.runId,
      thread_id: run.threadId,
      message: run.message,
      ...(run.attachments === undefined ? {} : { attachments: run.attachments }),
      ...(run.parentEntryId === undefined ? {} : { parent_entry_id: run.parentEntryId }),
      ...(run.config === undefined ? {} : { config: run.config }),
      ...(run.project === undefined ? {} : { project: run.project }),
      ...(run.mcp === undefined ? {} : { mcp: run.mcp }),
      ...(run.appCards === undefined ? {} : { app_cards: [...run.appCards] }),
      ...(run.viewing === undefined ? {} : { viewing: run.viewing }),
    });
  }

  steerRun(
    target: SandboxTarget,
    steer: Parameters<SandboxRouter["steerRun"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "run.steer", steer.threadId, steer.runId, options, {
      run_id: steer.runId,
      thread_id: steer.threadId,
      message: steer.message,
    });
  }

  stopRun(
    target: SandboxTarget,
    stop: Parameters<SandboxRouter["stopRun"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "run.stop", stop.threadId, stop.runId, options, {
      run_id: stop.runId,
      thread_id: stop.threadId,
      mode: stop.mode,
      reason: stop.reason,
    });
  }

  piCommand(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["piCommand"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "pi.command", request.threadId, undefined, options, {
      thread_id: request.threadId,
      command: request.command,
    });
  }

  evalPrepare(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["evalPrepare"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "eval.prepare", request.threadId, undefined, options, {
      thread_id: request.threadId,
      files: request.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size })),
    });
  }

  evalSnapshot(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["evalSnapshot"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "eval.snapshot", request.threadId, undefined, options, {
      thread_id: request.threadId,
      roots: [...request.roots],
      hash_paths: [...request.hashPaths],
    });
  }

  evalRead(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["evalRead"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "eval.read", request.threadId, undefined, options, {
      thread_id: request.threadId,
      files: request.files.map((f) => ({ path: f.path, size: f.size })),
    });
  }

  threadContext(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["threadContext"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "thread.context", request.threadId, undefined, options, {
      thread_id: request.threadId,
      max_bytes: request.maxBytes,
      reply_key: request.replyKey,
    });
  }

  compactThread(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["compactThread"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "thread.compact", request.threadId, request.runId, options, {
      run_id: request.runId,
      thread_id: request.threadId,
      ...(request.focus === undefined ? {} : { focus: request.focus }),
      model: request.model,
      ...(request.modelLimits === undefined ? {} : { model_limits: request.modelLimits }),
    });
  }

  branchSummary(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["branchSummary"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "thread.branch_summary", request.threadId, request.runId, options, {
      run_id: request.runId,
      thread_id: request.threadId,
      from_leaf_entry_id: request.fromLeafEntryId,
      to_entry_id: request.toEntryId,
      ...(request.focus === undefined ? {} : { focus: request.focus }),
      model: request.model,
      ...(request.modelLimits === undefined ? {} : { model_limits: request.modelLimits }),
    });
  }

  notebookExecute(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["notebookExecute"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(target, "notebook.execute", request.threadId, request.runId, options, {
      thread_id: request.threadId,
      run_id: request.runId,
      exec_id: request.execId,
      code: request.code,
      timeout_ms: request.timeoutMs,
      // KOBE-803: the timing and snapshot asks are added by the delivering replica, never stored
      // on the row (an older replica's strict decoder would refuse the row in a rolling deploy).
    });
  }

  notebookKernel(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["notebookKernel"]>[1],
    options?: SendOptions,
  ) {
    const kind = request.op === "interrupt" ? "notebook.interrupt" : "notebook.restart";
    return this.#send(target, kind, request.threadId, undefined, options, {
      thread_id: request.threadId,
      // KOBE-477: starting the kernel is an op of `notebook.restart` (no new command kind).
      ...(request.op === "start" ? { op: "start" } : {}),
    });
  }

  notebookInspect(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["notebookInspect"]>[1],
    options?: SendOptions,
  ) {
    return this.#send(
      target,
      "notebook.inspect",
      request.threadId,
      undefined,
      { ...options, wake: false },
      {
        thread_id: request.threadId,
        timeout_ms: request.timeoutMs,
        ...(request.refresh === true ? { refresh: true } : {}),
        ...(request.show === undefined ? {} : { show: request.show }),
      },
    );
  }

  notebookComplete(
    target: SandboxTarget,
    request: Parameters<SandboxRouter["notebookComplete"]>[1],
    options?: SendOptions,
  ) {
    const { threadId, timeoutMs, ...asked } = request;
    // KOBE-808: never woken for it, like a variables snapshot, and not activity: typing in the
    // editor keeps no sandbox awake (review L2).
    return this.#send(
      target,
      "notebook.inspect",
      threadId,
      undefined,
      { ...options, wake: false, activity: false },
      { thread_id: threadId, timeout_ms: timeoutMs, ...asked },
    );
  }

  wake(target: SandboxTarget): Promise<void> {
    return this.#waker.wake(target);
  }

  /**
   * Whether the sandbox is connected. With `threadId`, the sandbox that serves that thread
   * (KOBE-325: an eval thread's own sandbox, else the member's).
   */
  async isConnected(target: SandboxTarget, threadId?: string): Promise<boolean> {
    return (await this.#liveFor(target, threadId)) !== undefined;
  }

  async #liveFor(target: SandboxTarget, threadId?: string) {
    return withTeam(this.#db, target.teamId, async (tx) => {
      if (threadId === undefined) return liveConnection(tx, target, this.#tuning.staleConnectionMs);
      const res = await tx.execute<{ skill_eval: boolean }>(sql`
        SELECT skill_eval FROM threads WHERE team_id = ${target.teamId} AND id = ${threadId}`);
      const forThread = targetForThread(
        target.teamId,
        target.userId,
        threadId,
        res.rows[0]?.skill_eval === true,
      );
      return liveConnection(tx, forThread, this.#tuning.staleConnectionMs);
    });
  }

  /**
   * A command stored while no connection was live (seen inside its own transaction) is invisible
   * to a connection that registered and drained before that transaction committed, and nobody
   * hints it. Looking again once it is committed closes the gap: a connection already there is
   * hinted now; one that registers later drains the committed row itself.
   */
  async #hintLateConnection(target: SandboxTarget, threadId: string): Promise<void> {
    // Best effort and never awaited by the caller: it must not delay registering the command's
    // waiter (a wake failure needs it) or change the command's result.
    try {
      const live = await this.#liveFor(target, threadId);
      if (!live) return;
      if (live.replicaId === this.#replicaId) {
        this.#registry.get(live.connectionId)?.pokeCommands();
      } else {
        await this.#bus.notify(this.#db, { kind: "cmd", id: live.connectionId });
      }
    } catch (err) {
      this.#log.warn({ err }, "could not hint a late-connecting sandbox");
    }
  }

  async #send(
    target: SandboxTarget,
    kind: SandboxCommandKind,
    threadId: string,
    runId: string | undefined,
    options: SendOptions | undefined,
    frame: Record<string, unknown>,
  ): Promise<CommandOutcome> {
    if (this.#closed) return SHUTTING_DOWN;
    // A run's commands are spans of the run's trace (KOBE-274), linked to whatever caused them.
    const cause = trace.getActiveSpan()?.spanContext();
    const runScoped =
      runId === undefined
        ? {}
        : {
            parent: runParentContext(runId),
            ...(cause && trace.isSpanContextValid(cause) ? { links: [{ context: cause }] } : {}),
          };
    return withSpan(
      "sandbox.command",
      {
        ...runScoped,
        attributes: {
          ...idAttributes({
            teamId: target.teamId,
            userId: target.userId,
            threadId,
            runId,
          }),
          ...(runId === undefined ? {} : sessionAttributes({ threadId, userId: target.userId })),
          "kaiju.command.kind": kind,
        },
      },
      async (span) => {
        const sent = this.#withTraceContext(kind, runId, span, frame);
        const outcome = await this.#sendQueued(target, kind, threadId, runId, options, sent);
        span.setAttribute("kaiju.outcome", outcome.ok ? "ok" : outcome.error.code);
        return outcome;
      },
    );
  }

  /**
   * `run.start` / `thread.compact` carry the run's trace context (traceparent = this command span)
   * when the run is traced; the delivering replica strips it for agents without `trace_spans`.
   */
  #withTraceContext(
    kind: SandboxCommandKind,
    runId: string | undefined,
    span: Span,
    frame: Record<string, unknown>,
  ): Record<string, unknown> {
    if (runId === undefined || !this.#traceRuns() || !span.isRecording()) return frame;
    if (!startsRun(kind)) return frame;
    return {
      ...frame,
      trace: {
        traceparent: formatTraceparent(runTraceId(runId), span.spanContext().spanId),
        capture_content: telemetryState().captureContent,
      },
    };
  }

  async #sendQueued(
    target: SandboxTarget,
    kind: SandboxCommandKind,
    threadId: string,
    runId: string | undefined,
    options: SendOptions | undefined,
    frame: Record<string, unknown>,
  ): Promise<CommandOutcome> {
    const timeoutMs = options?.timeoutMs ?? this.#tuning.commandTimeoutMs[kind];
    const queued = await enqueueCommand(this.#db, this.#bus, {
      target,
      kind,
      threadId,
      ...(runId === undefined ? {} : { runId }),
      frame,
      requesterReplica: this.#replicaId,
      timeoutMs,
      staleMs: this.#tuning.staleConnectionMs,
      ...(options?.activity === false ? { activity: false } : {}),
    });
    if ("error" in queued) {
      return {
        ok: false,
        error: { code: "thread_not_found", message: "no such thread for this sandbox" },
      };
    }
    if (!queued.live && options?.wake === false) {
      // Never woken for it (KOBE-803): no live connection, no answer.
      this.#failWith(target.teamId, queued.id, {
        ok: false,
        error: { code: COMMAND_FAILURES.notConnected, message: "the sandbox is not connected" },
      });
    } else if (!queued.live && queued.evalThread) {
      // An eval thread's sandbox (KOBE-325) is started by the eval runner, never woken here: the
      // command waits for it to connect (or times out). The member's sandbox is never woken for it.
      void this.#hintLateConnection(target, threadId);
    } else if (!queued.live) {
      const starts = startsRun(kind);
      void this.#wakeFor(target, queued.id, timeoutMs, starts ? runId : undefined);
      void this.#hintLateConnection(target, threadId);
    } else if (queued.live.replicaId === this.#replicaId) {
      this.#registry.get(queued.live.connectionId)?.pokeCommands();
    }
    return this.#await(target.teamId, queued.id, timeoutMs);
  }

  /**
   * Wakes the sandbox for a waiting command. A definitive failure (no isolation runtime,
   * offboarded, not a member) fails the command at once; a transient one (API timeout, a pod slow
   * to appear) is retried with jittered backoff while the command still waits and the sandbox is
   * not connected, within a budget that ends before the command's deadline; then the command
   * fails `sandbox_unavailable` instead of timing out silently.
   */
  async #wakeFor(
    target: SandboxTarget,
    id: string,
    timeoutMs: number,
    runId: string | undefined,
  ): Promise<void> {
    const budget = Math.min(this.#tuning.wakeRetryBudgetMs, Math.max(0, timeoutMs - 2_000));
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#waker.wake(target, runId === undefined ? undefined : { runId });
        return;
      } catch (err) {
        if (err instanceof SandboxWakeError) {
          this.#log.warn({ err }, "sandbox wake refused");
          this.#fail(target.teamId, id, err);
          return;
        }
        this.#log.warn({ err, attempt }, "sandbox wake failed");
        const delay = Math.random() * Math.min(10_000, this.#tuning.wakeRetryBaseMs * 2 ** attempt);
        if (this.#closed || !this.#waiters.has(id)) return;
        if (Date.now() + delay - started >= budget) {
          this.#fail(
            target.teamId,
            id,
            new SandboxWakeError("sandbox_unavailable", "the sandbox could not be started"),
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, delay).unref());
        if (this.#closed || !this.#waiters.has(id)) return;
        if (await this.isConnected(target).catch(() => false)) return;
      }
    }
  }

  #fail(teamId: string, id: string, err: SandboxWakeError): void {
    this.#failWith(teamId, id, { ok: false, error: { code: err.code, message: err.message } });
  }

  #failWith(teamId: string, id: string, outcome: CommandOutcome): void {
    withTeam(this.#db, teamId, (tx) => completeCommand(tx, this.#bus, teamId, id, outcome))
      .then(() => this.onResult(id))
      .catch((e: unknown) => this.#log.warn({ err: e }, "could not fail a command"));
  }

  #await(teamId: string, id: string, timeoutMs: number): Promise<CommandOutcome> {
    return new Promise<CommandOutcome>((resolve) => {
      let done = false;
      let reading = false;
      let again = false;
      const finish = (outcome: CommandOutcome) => {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        clearInterval(poll);
        this.#waiters.delete(id);
        resolve(outcome);
      };
      const check = () => {
        if (done) return;
        if (reading) {
          again = true;
          return;
        }
        reading = true;
        takeResult(this.#db, teamId, id)
          .then((outcome) => {
            if (outcome) finish(outcome);
          })
          .catch((err: unknown) => this.#log.warn({ err }, "reading a command result failed"))
          .finally(() => {
            reading = false;
            if (again) {
              again = false;
              check();
            }
          });
      };
      const deadline = setTimeout(() => {
        expireCommand(this.#db, teamId, id)
          .then(finish)
          .catch(() =>
            finish({
              ok: false,
              error: { code: "timeout", message: "the sandbox did not answer in time" },
            }),
          );
      }, timeoutMs);
      deadline.unref();
      const poll = setInterval(check, this.#tuning.resultPollMs);
      poll.unref();
      this.#waiters.set(id, { teamId, check, abandon: finish });
      // Closed while the command was being stored: nobody waits for it here.
      if (this.#closed) finish(SHUTTING_DOWN);
    });
  }
}
