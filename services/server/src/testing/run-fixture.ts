import type { SessionSigningKey } from "@kaiju/session-token";
import { randomBytes, randomUUID } from "node:crypto";
import type { RunAgentResolver } from "../runs/seams.js";
import type { BlobStore } from "../retention/blobs.js";
import { expect } from "vitest";
import type { ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { WIRE_DEFAULTS } from "../sandbox-wire/constants.js";
import { TestBrowser, type TestResponse } from "./browser.js";
import { approvalKeyring } from "../approvals/index.js";
import type { StreamTimings } from "../event-stream/stream.js";
import { EventStreamFixture, PUBLIC_URL, must, type Person } from "./event-stream-fixture.js";
import { FakeSandbox, FakeSandboxAuth, isFake, sandboxListener } from "./fake-sandbox.js";
import type { ModelTokenDefaults } from "../models/token-limits.js";
import type { ServerDepsOptions } from "../deps.js";

/** Condition waits are bounded below the 30 s test timeout and sized for a loaded 2-CPU CI runner. */
const WAIT_MS = 25_000;

/**
 * Run orchestrator (KOBE-30) test world: two server replicas on one throwaway database, each with
 * a sandbox listener, and scripted sandboxes ("workspaces") that answer like Pi: per-thread session
 * entries, run events with per-run seqs, settle. Requests go over HTTP to either replica.
 */

export type RunStart = Extract<ServerToSandboxFrame, { type: "run.start" }>;
export type ThreadCompact = Extract<ServerToSandboxFrame, { type: "thread.compact" }>;
export type ThreadBranchSummary = Extract<ServerToSandboxFrame, { type: "thread.branch_summary" }>;

interface Entry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  [k: string]: unknown;
}

const entryId = () => randomBytes(4).toString("hex");

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { total: 0 },
};

/** A Pi `message_update` text delta, as Pi 1.0 sends it. */
export const piDelta = (delta: string) => ({
  type: "message_update",
  usage,
  assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta },
});

/** A sandbox agent with Pi behind it, scripted per test. */
export class FakeWorkspace {
  readonly sessions = new Map<string, Entry[]>();
  readonly #seqs = new Map<string, number>();
  readonly #restoring = new Map<string, Entry[]>();

  constructor(readonly sb: FakeSandbox) {
    sb.respond = (f) => this.#respond(f);
  }

  #respond(f: ServerToSandboxFrame): object | null | undefined {
    if (f.type === "session.restore") {
      // Volume lost: Pi's session is rebuilt from Postgres (D13/D15), written on the final part.
      const parts = [...(this.#restoring.get(f.thread_id) ?? []), ...(f.entries as Entry[])];
      if (f.final) {
        this.sessions.set(f.thread_id, parts);
        this.#restoring.delete(f.thread_id);
      } else {
        this.#restoring.set(f.thread_id, parts);
      }
      return { v: 1, type: "command.result", command_id: f.command_id, ok: true };
    }
    if (f.type !== "pi.command" || f.command.type !== "get_entries") return undefined;
    const session = this.sessions.get(f.thread_id) ?? [];
    const since = f.command.since;
    const at = since === undefined ? -1 : session.findIndex((e) => e.id === since);
    if (since !== undefined && at < 0) {
      return {
        v: 1,
        type: "command.result",
        command_id: f.command_id,
        ok: false,
        error: { code: "pi_rejected", message: "Entry not found" },
      };
    }
    return {
      v: 1,
      type: "command.result",
      command_id: f.command_id,
      ok: true,
      data: { entries: session.slice(at + 1), leafId: session.at(-1)?.id ?? null },
    };
  }

  starts(): RunStart[] {
    return this.sb.frames("run.start");
  }

  /** The `thread.compact` frames received (KOBE-213). */
  compactions(): ThreadCompact[] {
    return this.sb.frames("thread.compact");
  }

  async compacting(timeoutMs = WAIT_MS): Promise<ThreadCompact> {
    return this.sb.until(() => this.compactions().at(-1), timeoutMs);
  }

  /**
   * Pi answers `compact` (KOBE-213): on success a `compaction` entry is appended to the session
   * (Pi does not announce it) and the result goes back as `thread.compact_result`.
   */
  compacted(
    frame: ThreadCompact,
    outcome: { readonly summary: string } | { readonly code: string; readonly message: string },
  ): string | undefined {
    if ("code" in outcome) {
      this.sb.send({
        v: 1,
        type: "thread.compact_result",
        command_id: frame.command_id,
        thread_id: frame.thread_id,
        ok: false,
        error: { code: outcome.code, message: outcome.message },
      });
      return undefined;
    }
    const session = this.sessions.get(frame.thread_id) ?? [];
    const entry: Entry = {
      type: "compaction",
      id: entryId(),
      parentId: session.at(-1)?.id ?? null,
      timestamp: new Date().toISOString(),
      summary: outcome.summary,
      firstKeptEntryId: session.at(-1)?.id ?? "none",
      tokensBefore: 4242,
    };
    this.sessions.set(frame.thread_id, [...session, entry]);
    this.sb.send({
      v: 1,
      type: "thread.compact_result",
      command_id: frame.command_id,
      thread_id: frame.thread_id,
      ok: true,
      summary: outcome.summary,
      first_kept_entry_id: entry.firstKeptEntryId,
      tokens_before: 4242,
      estimated_tokens_after: 512,
    });
    return entry.id;
  }

  /** The `thread.branch_summary` frames received (KOBE-548). */
  branchSummaries(): ThreadBranchSummary[] {
    return this.sb.frames("thread.branch_summary");
  }

  async summarizing(timeoutMs = WAIT_MS): Promise<ThreadBranchSummary> {
    return this.sb.until(() => this.branchSummaries().at(-1), timeoutMs);
  }

  /**
   * Pi's kaiju-branch-summary command (KOBE-548): on success a `branch_summary` entry is appended
   * under `to_entry_id` (Pi does not announce it) and the result goes back as
   * `thread.branch_summary_result`. `report` overrides what the agent reports (a lying sandbox).
   */
  branchSummarized(
    frame: ThreadBranchSummary,
    outcome: { readonly summary: string } | { readonly code: string; readonly message: string },
    report?: { readonly entry_id: string; readonly parent_id: string },
  ): string | undefined {
    if ("code" in outcome) {
      this.sb.send({
        v: 1,
        type: "thread.branch_summary_result",
        command_id: frame.command_id,
        thread_id: frame.thread_id,
        ok: false,
        error: { code: outcome.code, message: outcome.message },
      });
      return undefined;
    }
    const session = this.sessions.get(frame.thread_id) ?? [];
    const entry: Entry = {
      type: "branch_summary",
      id: entryId(),
      parentId: frame.to_entry_id,
      timestamp: new Date().toISOString(),
      fromId: frame.from_leaf_entry_id,
      summary: outcome.summary,
      details: { readFiles: [], modifiedFiles: [] },
      fromHook: false,
    };
    this.sessions.set(frame.thread_id, [...session, entry]);
    this.sb.send({
      v: 1,
      type: "thread.branch_summary_result",
      command_id: frame.command_id,
      thread_id: frame.thread_id,
      ok: true,
      ...(report ?? { entry_id: entry.id, parent_id: frame.to_entry_id }),
    });
    return entry.id;
  }

  async started(runId: string, timeoutMs = WAIT_MS): Promise<RunStart> {
    return this.sb.until(() => this.starts().find((f) => f.run_id === runId), timeoutMs);
  }

  event(start: { run_id: string; thread_id: string }, event: Record<string, unknown>): void {
    const seq = (this.#seqs.get(start.run_id) ?? 0) + 1;
    this.#seqs.set(start.run_id, seq);
    this.sb.event(start.run_id, start.thread_id, seq, event);
  }

  lastSeq(runId: string): number {
    return this.#seqs.get(runId) ?? 0;
  }

  /**
   * Pi answers the prompt: the user entry (on the requested branch), streamed text, the assistant
   * entry, `turn_end` (entries mirrored), and `agent_settled` unless `settle` is false.
   */
  reply(start: RunStart, text: string, settle = true): { user: string; assistant: string } {
    // The agent appends the run's app cards it does not have before the prompt (KOBE-440).
    const known = this.sessions.get(start.thread_id) ?? [];
    const cards = (start.app_cards ?? []).filter((c) => !known.some((e) => e.id === c.id));
    const session = [...known, ...(cards as Entry[])];
    const now = new Date().toISOString();
    const parent = start.parent_entry_id ?? session.at(-1)?.id ?? null;
    const user: Entry = {
      type: "message",
      id: entryId(),
      parentId: parent,
      timestamp: now,
      message: { role: "user", content: start.message },
    };
    const assistant: Entry = {
      type: "message",
      id: entryId(),
      parentId: user.id,
      timestamp: now,
      message: { role: "assistant", content: [{ type: "text", text }] },
    };
    this.sessions.set(start.thread_id, [...session, user, assistant]);
    this.event(start, { type: "agent_start" });
    this.event(start, { type: "message_start", message: { role: "assistant" } });
    for (const chunk of text.match(/.{1,3}/gs) ?? []) {
      this.event(start, piDelta(chunk));
    }
    this.event(start, { type: "message_end", message: { role: "assistant" } });
    this.event(start, { type: "turn_end", message: { role: "assistant" } });
    if (settle) this.event(start, { type: "agent_settled" });
    return { user: user.id, assistant: assistant.id };
  }

  async acked(runId: string): Promise<void> {
    await this.sb.until(() => this.sb.acked(runId) >= this.lastSeq(runId));
  }

  kill(): void {
    this.sb.close();
  }
}

export interface RunWorld {
  readonly team: string;
  readonly owner: Person;
  readonly target: { teamId: string; userId: string };
}

export class RunFixture {
  readonly fx = new EventStreamFixture();
  readonly auth = new FakeSandboxAuth();
  readonly listeners: Awaited<ReturnType<typeof sandboxListener>>[] = [];
  readonly #runEnds = new Set<Promise<void>>();
  readonly workspaces: FakeWorkspace[] = [];

  async setup(
    options: {
      readonly startTimeoutMs?: number;
      readonly stopGraceMs?: number;
      /** The run-start agent resolver (KOBE-46/47 seam); default `PINNED_AGENTS`. */
      readonly agents?: RunAgentResolver;
      /** Object storage for skill bundles (KOBE-82): both replicas share it. */
      readonly blobs?: BlobStore;
      /** Event stream timers for both replicas (e.g. a short `revalidateMs` for revocation tests). */
      readonly streamTimings?: Partial<StreamTimings>;
      /** Limits of models without their own (KOBE-259). */
      readonly modelTokenDefaults?: ModelTokenDefaults;
      /** Mint run tokens (KOBE-118) for agents announcing `run_token`. */
      readonly runTokenKey?: SessionSigningKey;
      /** A run's sandbox byte budget (default: the wire's). */
      readonly runMaxBytes?: number;
      /** The server's own model calls (KOBE-219 titles): a (fake) gateway and the token key. */
      readonly serverCalls?: { readonly gatewayUrl: string; readonly key: SessionSigningKey };
      /** Answer ratings as trace scores (KOBE-275): a (fake) sink for both replicas. */
      readonly feedbackScores?: ServerDepsOptions["feedbackScores"];
      /** mcp-proxy's app-calls endpoint (KOBE-436): a (fake) caller for both replicas. */
      readonly appCaller?: ServerDepsOptions["appCaller"];
    } = {},
  ): Promise<void> {
    const timings = options.streamTimings === undefined ? {} : { timings: options.streamTimings };
    await this.fx.setup([timings, timings], () => ({
      approvalKeys: approvalKeyring("run-fixture-approval-key-".padEnd(48, "k")),
      ...(options.blobs === undefined ? {} : { blobs: options.blobs }),
      ...(options.modelTokenDefaults === undefined
        ? {}
        : { modelTokenDefaults: options.modelTokenDefaults }),
      ...(options.serverCalls === undefined ? {} : { serverCalls: options.serverCalls }),
      ...(options.feedbackScores === undefined ? {} : { feedbackScores: options.feedbackScores }),
      ...(options.appCaller === undefined ? {} : { appCaller: options.appCaller }),
      sandboxWire: {
        sweep: false,
        ...(options.runTokenKey === undefined ? {} : { runTokenKey: options.runTokenKey }),
        tuning: {
          batchWindowMs: 20,
          resultPollMs: 100,
          lostGraceMs: 0,
          helloTimeoutMs: 2_000,
          ...(options.runMaxBytes === undefined ? {} : { runMaxBytes: options.runMaxBytes }),
          commandTimeoutMs: {
            ...WIRE_DEFAULTS.commandTimeoutMs,
            "run.start": options.startTimeoutMs ?? 5_000,
            "run.stop": 5_000,
            "thread.compact": options.startTimeoutMs ?? 10_000,
          },
        },
      },
      runs: {
        sweep: false,
        ...(options.agents === undefined ? {} : { agents: options.agents }),
        tuning: {
          stopGraceMs: options.stopGraceMs ?? 300,
          stallMs: 0,
          startDeadlineMs: 0,
          stopResendMs: 0,
        },
      },
    }));
    for (const r of this.fx.replicas) this.#trackRunEnds(r.deps.runs);
    for (let i = 0; i < this.fx.replicas.length; i += 1) {
      this.listeners.push(await sandboxListener(this.fx.replica(i).deps, this.auth));
    }
  }

  /**
   * The sandbox wire fires `onRunEnded` (bind the prompt entry, advance the thread's queue) without
   * anyone awaiting it, after the run is already `completed`: `quiesce()` waits for those.
   */
  #trackRunEnds(runs: {
    onRunEnded: (event: { teamId: string; runId: string; threadId: string }) => Promise<void>;
  }): void {
    const original = runs.onRunEnded.bind(runs);
    runs.onRunEnded = (event) => {
      const task = original(event).finally(() => this.#runEnds.delete(task));
      this.#runEnds.add(task);
      return task;
    };
  }

  /**
   * Waits until nothing the runs started is still in flight: every `onRunEnded` (and the queue
   * advance it ends in) and the orchestrators' own tracked tasks. A test that counts statements
   * calls it after a run completes, so the run's tail cannot land in the next measured window.
   */
  async quiesce(): Promise<void> {
    do {
      while (this.#runEnds.size > 0) await Promise.allSettled([...this.#runEnds]);
      for (const r of this.fx.replicas) await r.deps.runs.idle();
    } while (this.#runEnds.size > 0);
  }

  async teardown(): Promise<void> {
    for (const w of this.workspaces) w.kill();
    for (const r of this.fx.replicas) {
      r.deps.runs.close();
      await r.deps.runs.idle();
    }
    for (const l of this.listeners) await l.close();
    await this.fx.teardown();
  }

  async world(members = 0): Promise<RunWorld & { readonly others: Person[] }> {
    const owner = await this.fx.person(`o${randomBytes(2).toString("hex")}`);
    const others: Person[] = [];
    for (let i = 0; i < members; i += 1) {
      others.push(await this.fx.person(`m${randomBytes(2).toString("hex")}`));
    }
    const team = await this.fx.team(`r-${randomBytes(8).toString("hex")}`, owner, others);
    return { team, owner, others, target: { teamId: team, userId: owner.id } };
  }

  /** A person in a team as a member (signed in, active team set). */
  async member(team: string): Promise<Person> {
    const p = await this.fx.person(`p${randomBytes(2).toString("hex")}`);
    await this.fx.addMember(team, p);
    await this.fx.activate(p, team);
    return p;
  }

  /** The person's browser against another replica (same session cookie and team). */
  on(replica: number, p: Person): TestBrowser {
    const b = new TestBrowser(this.fx.replica(replica).app, PUBLIC_URL);
    for (const [k, v] of p.browser.cookies) b.cookies.set(k, v);
    b.team = p.browser.team;
    return b;
  }

  async thread(p: Person, replica = 0): Promise<string> {
    const res = await this.on(replica, p).post("/v1/threads", { title: "t" });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.thread_id as string;
  }

  /**
   * A scripted sandbox agent. `capabilities` is what its hello advertises: a current agent
   * (default) lists `skill_bundles`; `null` sends no capabilities at all, like an older agent.
   */
  async connect(
    w: RunWorld,
    replica = 0,
    capabilities: readonly string[] | null = ["skill_bundles"],
  ): Promise<FakeWorkspace> {
    const token = this.auth.issue({ sandboxId: randomUUID(), teamId: w.team, userId: w.owner.id });
    const sb = await FakeSandbox.connect(must(this.listeners[replica], "listener").url, token);
    if (!isFake(sb)) throw new Error(`upgrade refused: ${sb.status}`);
    const claims = this.auth.verify(token);
    sb.hello(claims.sub, [], undefined, capabilities ?? undefined);
    await sb.ready();
    const ws = new FakeWorkspace(sb);
    this.workspaces.push(ws);
    return ws;
  }

  async send(
    p: Person,
    threadId: string,
    content: string,
    replica = 0,
    extra: Record<string, unknown> = {},
  ): Promise<TestResponse> {
    return this.on(replica, p).post(`/v1/threads/${threadId}/messages`, { content, ...extra });
  }

  /** Sends and expects 201; returns the run id. */
  async message(p: Person, threadId: string, content: string, replica = 0): Promise<string> {
    const res = await this.send(p, threadId, content, replica);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.run_id as string;
  }

  async run(team: string, runId: string) {
    const { rows } = await this.fx.admin.query<{
      status: string;
      queue_pos: number | null;
      retry_of_run_id: string | null;
      parent_entry_id: string | null;
      user_entry_id: string | null;
      approval_mode: string;
      input: string;
      thread_id: string;
    }>(
      `SELECT status, queue_pos, retry_of_run_id, parent_entry_id, user_entry_id, approval_mode,
              input, thread_id
         FROM runs WHERE team_id = $1 AND id = $2`,
      [team, runId],
    );
    return must(rows[0], "run");
  }

  async status(team: string, runId: string): Promise<string> {
    return (await this.run(team, runId)).status;
  }

  async threadStatus(team: string, threadId: string): Promise<string> {
    const { rows } = await this.fx.admin.query<{ status: string }>(
      `SELECT status FROM threads WHERE team_id = $1 AND id = $2`,
      [team, threadId],
    );
    return must(rows[0], "thread").status;
  }

  async events(team: string, runId: string) {
    const { rows } = await this.fx.admin.query<{
      seq: number;
      type: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT seq, type, payload FROM run_events WHERE team_id = $1 AND run_id = $2 ORDER BY seq`,
      [team, runId],
    );
    return rows;
  }

  async types(team: string, runId: string): Promise<string[]> {
    return (await this.events(team, runId)).map((e) => e.type);
  }

  async auditActions(team: string): Promise<string[]> {
    const { rows } = await this.fx.admin.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE team_id = $1 ORDER BY seq`,
      [team],
    );
    return rows.map((r) => r.action);
  }

  /** Waits (polling) until the run has `status`. */
  async until(team: string, runId: string, status: string, timeout = WAIT_MS): Promise<void> {
    await expect.poll(() => this.status(team, runId), { timeout, interval: 25 }).toBe(status);
  }
}
