import {
  APPROVAL_MODES,
  APPROVAL_TTL_MS,
  MEMORY_TOOLS,
  PROJECT_TOOLS,
  SAVE_SHARED_FILES_TOOL,
  SHARED_FILE_TOOLS,
  SKILL_DRAFT_AGENT_TOOLS,
  AGENT_DRAFT_AGENT_TOOLS,
  approvalModeSchema,
  builtinToolDescriptor,
  isSharedFileTool,
  type ApprovalMode,
  type JsonObject,
  type PolicyDecision,
  type PolicyEngine,
  type PolicyInput,
  type PolicyReason,
  type SavePlace,
  type ToolDescriptor,
  type ToolRegistry,
} from "@kaiju/protocol";
import { type PolicyCheckFrame, type PolicyResultFrame } from "@kaiju/protocol/sandbox-wire";
import { eq, getMembership, sql, users, withTeam, type KaijuDb } from "@kaiju/db";
import { kaijuMetrics } from "@kaiju/telemetry";
import { isArtifactTool } from "../artifacts/allowed.js";
import { logger } from "../logger.js";
import { appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import { readApprovalFloor, strictestApprovalMode } from "../policy/approval-floor.js";
import { runsStartedBy } from "../runs/started-by.js";
import { neverPromptReason } from "../policy/evaluate.js";
import { appliedUserRule, recordRuleApplied } from "../policy/rule-applied.js";
import {
  appliedDangerousMode,
  dangerousToolsFor,
  recordDangerousApplied,
} from "../policy/dangerous-mode.js";
import { loadRunAgentTools } from "../policy/run-agent-tools.js";
import { guardViewedFile, proposeAvailable } from "../policy/viewed-file-guard.js";
import { EDITOR_TOOLS, guardEditorFile } from "../policy/editor-file-guard.js";
import { guardKaijuAdmin } from "../policy/kaiju-admin-guard.js";
import { guardKaijuAdminCall } from "../kaiju-mcp/person-guard.js";
import { guardGitToolCall } from "../git-tools/guard.js";
import { guardResourceToolCall } from "../mcp/resources/gate.js";
import { recordSkippedActionInTx } from "../policy/skipped-actions.js";
import { decideAcrossRuns, policyInputFor } from "../mcp/decide-policy.js";
import { loadActiveRuns } from "../mcp/run-context.js";
import { findAgentPlace } from "../projects/agent-places.js";
import { toolCallLink } from "../thread-file-links/paths.js";
import { recordWorkspaceLink } from "../thread-file-links/record.js";
import type {
  ApprovalBroker,
  ApprovalOutcome,
  RunPolicyContextSource,
  SandboxTarget,
} from "./types.js";

/**
 * `policy.check` → the policy engine (D29, KOBE-35). The sandbox sends a tool name and an input,
 * nothing else; everything the decision depends on is the server's: the run and thread (under the
 * team's RLS, owned by this connection's user and still active), live membership and account,
 * the effective approval mode (clamped to the floor), and the tool descriptor (engine registry).
 * The engine is called outside any team transaction (it opens its own reads). `require_approval`
 * never reaches the sandbox: the {@link ApprovalBroker} resolves it (KOBE-37) while the sandbox
 * waits with `policy.pending`. Every failure is a deny (fail closed).
 */

/** The stricter of `mode` and `floor` (a run is never looser than the floor). */
export function clampApprovalMode(mode: ApprovalMode, floor: ApprovalMode): ApprovalMode {
  return strictestApprovalMode(mode, floor);
}

export { dangerousToolsFor };

/**
 * Tools whose approval the server asks itself, over an input it builds (KOBE-579, CM6): the
 * policy check answers `allow` instead of asking, tells the caller through `onDeferred`, and the
 * tool's frame handler asks for the signed approval (`sandbox-wire/project-commit.ts`,
 * `shared-files.ts`). A rule that allows `commit_project` outright still allows it without any
 * approval. For the shared file tools the handler also decides whether to ask at all
 * ({@link decideServerCall}, KOBE-1212): an allow is left to it like an ask, so a remembered
 * approval is recorded once, where it is used.
 */
export const SERVER_APPROVED_TOOLS: ReadonlySet<string> = new Set([
  "commit_project",
  ...SHARED_FILE_TOOLS,
]);

/** Server-side denials decided before the engine runs (protocol policy.ts: stage `site_deny`). */
export type ServerDenyCode = "policy_error" | "run_not_active" | "not_a_member" | "unknown_tool";

export function denyReason(code: ServerDenyCode, message: string): PolicyReason {
  return { code, stage: "site_deny", message: message.slice(0, 1000) };
}

type Deny = Extract<PolicyResultFrame, { decision: "deny" }>;
type Allow = Extract<PolicyResultFrame, { decision: "allow" }>;

/** A `deny` result; with no engine reasons, `code` names why (default `policy_error`). */
export function denyFrame(
  frame: PolicyCheckFrame,
  reasons: readonly PolicyReason[],
  message: string,
  code: ServerDenyCode = "policy_error",
): Deny {
  return {
    v: 1,
    type: "policy.result",
    request_id: frame.request_id,
    run_id: frame.run_id,
    tool_call_id: frame.tool_call_id,
    decision: "deny",
    reasons: reasons.length > 0 ? [...reasons] : [denyReason(code, message)],
    message: message.slice(0, 2000),
  };
}

/** Default broker until approvals exist (KOBE-37): deny, saying why. */
export const DENY_APPROVALS: ApprovalBroker = {
  request(request) {
    return Promise.resolve({
      decision: "deny",
      reasons: request.decision.reasons,
      message:
        "This tool call needs your approval, and approvals are not available yet, so it was denied.",
    } satisfies ApprovalOutcome);
  },
};

/**
 * Run policy context from Postgres: the site floor (`readApprovalFloor`, spec D6: site-wide
 * only, no team floor) and the run's own mode, fixed at creation by the orchestrator
 * (`runs.approval_mode`, KOBE-30), and the run's agent's tool lists (KOBE-481, KOBE-776). An unreadable floor is the
 * strictest mode (`ask-all`); a failed read throws, and the call is denied.
 */
export function createDbRunContextSource(): RunPolicyContextSource {
  return {
    async load(tx, run) {
      const floor = await readApprovalFloor(tx);
      const res = await tx.execute<{ approval_mode: string; viewed_path: string | null }>(sql`
        SELECT approval_mode, viewing ->> 'path' AS viewed_path
          FROM runs WHERE team_id = ${run.teamId} AND id = ${run.runId}`);
      const mode = approvalModeSchema.safeParse(res.rows[0]?.approval_mode);
      // KOBE-493: the run's viewed file (also set by Retry and regenerate), for the guard.
      const viewedPath = res.rows[0]?.viewed_path ?? undefined;
      // KOBE-481/776: the agent's own tools.deny and tools.allow in every mode; AC1: its
      // Dangerous tools.
      const agent = await loadRunAgentTools(tx, run);
      return {
        floor,
        ...(mode.success ? { approvalMode: mode.data } : {}),
        toolsAllow: agent.toolsAllow,
        toolsDeny: agent.toolsDeny,
        ...(agent.dangerousTools.length > 0 ? { dangerousTools: agent.dangerousTools } : {}),
        ...(viewedPath === undefined ? {} : { viewedPath }),
      };
    },
  };
}

export interface PolicyCheckDeps {
  readonly db: KaijuDb;
  readonly engine: PolicyEngine;
  readonly registry: ToolRegistry;
  readonly approvals: ApprovalBroker;
  readonly runContext: RunPolicyContextSource;
  /** Run event cap (`WireTuning.runMaxEvents`). */
  readonly runMaxEvents: number;
  /** Pause before the single retry of a failed evaluation (default 150 ms). */
  readonly retryDelayMs?: number;
}

const DEFAULT_RETRY_DELAY_MS = 150;

export type Evaluated =
  | { readonly reason: PolicyReason }
  | {
      readonly input: PolicyInput;
      readonly decision: PolicyDecision;
      /** The run's viewed file (KOBE-493), if any. */
      readonly viewedPath?: string;
    };

/** The engine's own fail-closed deny (an internal error, already reported through `onError`). */
function isInternalError(decision: PolicyDecision): boolean {
  const first = decision.reasons[0];
  return (
    decision.effect === "deny" &&
    first?.code === "policy_error" &&
    first.message.startsWith("Policy could not be evaluated")
  );
}

/**
 * Builds the input and asks the engine. Both are read-only, so a transient failure (a pooled
 * connection dropped or timed out under load, KOBE-242) is retried once before the call is denied;
 * a second failure still denies (fail closed) and is logged with its cause.
 */
async function evaluateOnce(
  deps: PolicyCheckDeps,
  target: SandboxTarget,
  frame: PolicyCheckFrame,
  place?: SavePlace,
): Promise<Evaluated> {
  const built = await buildInput(deps, target, frame, place);
  if ("code" in built) return { reason: built };
  const { input, viewedPath } = built;
  return {
    input,
    decision: await deps.engine.decide(input),
    ...(viewedPath === undefined ? {} : { viewedPath }),
  };
}

export async function retryEvaluation(
  run: () => Promise<Evaluated>,
  delayMs: number,
  onError: (err: unknown, attempt: number) => void,
): Promise<Evaluated> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = await run();
      if (!("decision" in out) || !isInternalError(out.decision) || attempt > 1) return out;
    } catch (err) {
      onError(err, attempt);
      if (attempt > 1) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

function evaluateWithRetry(
  deps: PolicyCheckDeps,
  target: SandboxTarget,
  frame: PolicyCheckFrame,
  place?: SavePlace,
) {
  return retryEvaluation(
    () => evaluateOnce(deps, target, frame, place),
    deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
    (err, attempt) =>
      logger.error(
        { err, attempt, runId: frame.run_id, tool: frame.tool },
        "policy.check evaluation failed",
      ),
  );
}

async function accountActive(db: KaijuDb, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, userId));
  return row !== undefined && row.deactivatedAt === null;
}

const EVAL_NO_PROMPT: PolicyReason = {
  code: "eval_run_no_prompt",
  stage: "prompt",
  message: "Skill eval runs never ask for approval; this call was denied.",
};

const EVAL_ISOLATED: PolicyReason = {
  code: "eval_run_isolated",
  stage: "prompt",
  message:
    "Skill evals never use your memory, projects or synced workspace files; this call was denied.",
};
/**
 * Never in an eval run: memory, projects, `propose_file_edit` (KOBE-462), `open_file` (KOBE-484)
 * and the editor tools (KOBE-848), which read and target the member's synced workspace and
 * editor, not the eval sandbox's files.
 */
const EVAL_ISOLATED_TOOLS: ReadonlySet<string> = new Set([
  ...MEMORY_TOOLS,
  ...PROJECT_TOOLS,
  ...SHARED_FILE_TOOLS,
  "propose_file_edit",
  "open_file",
  ...EDITOR_TOOLS,
  // KOBE-962: the member's skill drafts are never an eval's business.
  ...SKILL_DRAFT_AGENT_TOOLS,
  // KOBE-1034: nor are the member's agent drafts (scenario runs are eval threads too).
  ...AGENT_DRAFT_AGENT_TOOLS,
]);

/**
 * `run_python` with a `path` (KOBE-464) runs the member's synced copy and saves into it: in an eval
 * run only `code` is allowed, which runs in the eval sandbox's own kernel like bash.
 */
function evalIsolatedCall(tool: string, input: unknown): boolean {
  if (EVAL_ISOLATED_TOOLS.has(tool)) return true;
  return (
    tool === "run_python" &&
    typeof input === "object" &&
    input !== null &&
    (input as { path?: unknown }).path !== undefined
  );
}

async function evalThreadKind(
  db: KaijuDb,
  teamId: string,
  threadId: string,
): Promise<{ readonly eval: boolean; readonly scenario: boolean }> {
  const res = await withTeam(db, teamId, (tx) =>
    tx.execute<{ skill_eval: boolean; scenario: boolean }>(sql`
      SELECT skill_eval, agent_scenario_run_id IS NOT NULL AS scenario
        FROM threads WHERE team_id = ${teamId} AND id = ${threadId}`),
  );
  const row = res.rows[0];
  return { eval: row?.skill_eval === true, scenario: row?.skill_eval === true && row.scenario };
}

/**
 * KOBE-1032 (Agent builder 5.7): a scenario run never changes anything outside its sandbox, so a
 * connector tool that writes is skipped even when allow-listed (and listed in the result).
 */
const SCENARIO_CONNECTOR_WRITE: PolicyReason = {
  code: "scenario_connector_write",
  stage: "approval_mode",
  message:
    "Scenario runs never change anything outside their sandbox: this connector tool writes, so it was skipped.",
};

/** A connector (MCP) tool that is not read-only, by its server-derived risk. */
const connectorWrite = (tool: { readonly source: string; readonly risk: string }) =>
  tool.source === "mcp" && tool.risk !== "read";

/**
 * KOBE-1212: where a shared file call would act, for the rules that name a folder by id. Only a
 * place this run may save to; else none, and no allow rule matches (the handler says why).
 */
async function placeOf(
  deps: PolicyCheckDeps,
  target: SandboxTarget,
  frame: PolicyCheckFrame,
): Promise<SavePlace | undefined> {
  const { folder } = frame.input as { folder?: unknown };
  if (!isSharedFileTool(frame.tool) || typeof folder !== "string") return undefined;
  const run = { owner: target, threadId: frame.thread_id, runId: frame.run_id };
  const found = await findAgentPlace(deps.db, run, folder.slice(folder.lastIndexOf("/") + 1));
  return found.ok ? { kind: found.place.kind, id: found.place.id } : undefined;
}

/** Builds the engine input from server state (and the run's viewed file), or the reason to deny. */
async function buildInput(
  deps: PolicyCheckDeps,
  target: SandboxTarget,
  frame: PolicyCheckFrame,
  knownPlace?: SavePlace,
): Promise<{ readonly input: PolicyInput; readonly viewedPath?: string } | PolicyReason> {
  const loaded = await withTeam(deps.db, target.teamId, async (tx) => {
    const res = await tx.execute<{
      status: string;
      kind: string;
      trigger: "user" | "schedule";
      thread_id: string;
      owner_user_id: string;
      agent_id: string | null;
      agent_version: number | null;
      project_id: string | null;
    }>(sql`
      SELECT r.status, r.kind, r.trigger, r.thread_id, t.owner_user_id, t.agent_id, t.agent_version,
             t.project_id
        FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${target.teamId} AND r.id = ${frame.run_id}`);
    const row = res.rows[0];
    if (!row) return undefined;
    const context = await deps.runContext.load(tx, {
      teamId: target.teamId,
      runId: frame.run_id,
      threadId: row.thread_id,
    });
    // KOBE-1212: a run the server started on a schedule's behalf is a `user` run too.
    const startedBy =
      frame.tool === SAVE_SHARED_FILES_TOOL
        ? (await runsStartedBy(tx, target.teamId, [frame.run_id])).get(frame.run_id)
        : undefined;
    return { row, context, startedBy };
  });
  if (!loaded) return denyReason("run_not_active", "The run was not found.");
  const { row, context, startedBy } = loaded;
  if (row.owner_user_id !== target.userId || row.thread_id !== frame.thread_id) {
    return denyReason("run_not_active", "The run does not belong to this sandbox.");
  }
  if (row.status !== "running" && row.status !== "waiting_approval") {
    return denyReason("run_not_active", "The run has ended.");
  }
  // A compaction (KOBE-213) makes no tool calls (the wire refuses them first; second line).
  if (row.kind !== "message") {
    return denyReason("run_not_active", "A compaction makes no tool calls.");
  }
  if (!(await accountActive(deps.db, target.userId))) {
    return denyReason("not_a_member", "The account is deactivated.");
  }
  if ((await getMembership(deps.db, target.teamId, target.userId)) === null) {
    return denyReason("not_a_member", "You are no longer a member of this team.");
  }
  const tool = await deps.registry.resolve(target.teamId, frame.tool);
  if (tool === undefined) {
    return denyReason("unknown_tool", `${frame.tool.slice(0, 256)} is not a known tool.`);
  }
  const place = knownPlace ?? (await placeOf(deps, target, frame));
  const projectId = context.projectId ?? row.project_id ?? undefined;
  const scheduled = row.trigger === "schedule";
  const requested = scheduled ? "auto" : (context.approvalMode ?? "ask-on-write");
  if (!APPROVAL_MODES.includes(context.floor)) {
    return denyReason("policy_error", "The approval mode floor is unavailable.");
  }
  const mode = clampApprovalMode(
    APPROVAL_MODES.includes(requested) ? requested : "ask-on-write",
    context.floor,
  );
  const input = {
    actor: { user_id: target.userId, kind: row.trigger },
    team_id: target.teamId,
    agent: {
      agent_id: row.agent_id,
      version: row.agent_version,
      tools_allow: [...(context.toolsAllow ?? [])],
      tools_deny: [...(context.toolsDeny ?? [])],
      dangerous_tools: dangerousToolsFor(context),
    },
    run: {
      run_id: frame.run_id,
      thread_id: row.thread_id,
      approval_mode: mode,
      ...(startedBy === undefined ? {} : { started_by: startedBy }),
    },
    tool,
    tool_call_id: frame.tool_call_id,
    ...(frame.parent_tool_call_id === undefined
      ? {}
      : { parent_tool_call_id: frame.parent_tool_call_id }),
    input: frame.input,
    context: {
      enforcement_point: "sandbox",
      ...(projectId === undefined ? {} : { project_id: projectId }),
      ...(place === undefined ? {} : { place }),
      // Required for MCP tools (protocol policy.ts). The engine applies the stricter of this and
      // the team's real exposure from its ConnectorStateSource, so the server's own state decides
      // (KOBE-37: without it every MCP call was `invalid_input`; KOBE-58/59 may narrow it here).
      ...(tool.source === "mcp" ? { connector_exposure: "all" as const } : {}),
    },
  } as PolicyInput;
  return context.viewedPath === undefined ? { input } : { input, viewedPath: context.viewedPath };
}

/**
 * Appends `policy.denied` unless the run's budget for them is spent (`mayRecord`, a per-run token
 * bucket) or the run is at its event cap: a sandbox looping on denied calls can't grow the stream.
 */
async function recordDenied(
  deps: PolicyCheckDeps,
  teamId: string,
  frame: PolicyCheckFrame,
  reasons: readonly PolicyReason[],
  mayRecord: () => boolean,
) {
  if (!mayRecord()) return;
  try {
    await withAppendTx(deps.db, teamId, async (tx) => {
      const run = await tx.execute<{ last_seq: number }>(sql`
        SELECT last_seq FROM runs WHERE team_id = ${teamId} AND id = ${frame.run_id}`);
      // Keep room for the terminal event (as the ingest does).
      if ((run.rows[0]?.last_seq ?? deps.runMaxEvents) + 2 > deps.runMaxEvents) return;
      await appendRunEventsInTx(tx, teamId, frame.run_id, [
        {
          type: "policy.denied",
          payload: { tool_call_id: frame.tool_call_id, tool: frame.tool, reasons: [...reasons] },
        },
      ]);
    });
  } catch {
    // The run ended meanwhile, or the event did not fit its schema: the deny itself stands.
  }
}

/**
 * A scheduled run's denied call (D32), recorded for the run's report. Only scheduled runs get a row
 * (the insert checks the run's trigger itself). A failure is logged: the deny stands either way.
 */
async function recordSkipped(
  deps: PolicyCheckDeps,
  teamId: string,
  frame: PolicyCheckFrame,
  risk: PolicyDecision["risk"],
  reasons: readonly PolicyReason[],
): Promise<void> {
  const reason = reasons[0];
  if (reason === undefined) return;
  try {
    await withTeam(deps.db, teamId, (tx) =>
      recordSkippedActionInTx(tx, {
        teamId,
        runId: frame.run_id,
        toolCallId: frame.tool_call_id,
        tool: frame.tool,
        risk,
        reason: reason.code,
      }),
    );
  } catch (err) {
    logger.warn({ err, runId: frame.run_id }, "could not record a skipped action");
  }
}

/**
 * An allowed file tool call links its thread to the path (KOBE-610, thread-file-map §3): Pi's file
 * tools and `share_file`/`open_file`/`run_python`, never `bash` (TFM2) nor an MCP tool. The path is
 * in the thread owner's workspace (`buildInput` checked the sandbox is the owner's); paths outside
 * `/workspace` are ignored. Best effort: a failure is logged and the call stays allowed.
 */
async function recordFileLink(
  deps: PolicyCheckDeps,
  target: SandboxTarget,
  frame: PolicyCheckFrame,
  source: string,
): Promise<void> {
  if (source === "mcp") return;
  const link = toolCallLink(frame.tool, frame.input);
  if (link === undefined) return;
  try {
    await withTeam(deps.db, target.teamId, (tx) =>
      recordWorkspaceLink(tx, {
        teamId: target.teamId,
        threadId: frame.thread_id,
        ownerUserId: target.userId,
        path: link.path,
        access: link.access,
      }),
    );
  } catch (err) {
    logger.warn({ err, runId: frame.run_id, tool: frame.tool }, "could not record a file link");
  }
}

/**
 * Calls decided under every active run of the sandbox, not only the run the frame names: the
 * server can't tell which of one user's runs issued a call (the sandbox names the run, holds every
 * run's tokens and sends every run's events; KOBE-800 ledger), so naming a laxer sibling must not
 * buy a laxer decision where the server itself acts on the decision:
 * - connector (MCP) calls: the proxy decides them under every run anyway (KOBE-777, review P2-3);
 * - tools the server runs itself through a gated frame (KOBE-800: memory, project commit, files,
 *   artifacts, notebook, skill draft): their effects reach state the runs share (the member's
 *   memory, workspace files, Workbench, projects). These are exactly the tools whose allowance the
 *   connection records (`BOUND_TOOLS`): a gated frame passes only with one.
 * Tools the sandbox runs on its own (Pi's file tools, bash) gain nothing here: a compromised
 * sandbox runs those without asking.
 */
export function decidedAcrossRuns(tool: Pick<ToolDescriptor, "name" | "source">): boolean {
  return tool.source === "mcp" || isArtifactTool(tool.name);
}

/**
 * A call {@link decidedAcrossRuns} (KOBE-777, KOBE-800): one user's runs share one sandbox, so the
 * call is decided under every active run of it with the MCP proxy's rule (`decideAcrossRuns`):
 * the named run's deny stands, an allow needs every run to allow, and anything else needs the
 * member's signed approval of exactly this input in the named run (asked now, through the broker;
 * for `commit_project` by its own frame over the server's input). The named run's own decision
 * stands when every run allows it, or when it asks or denies itself.
 */
async function acrossSandboxRuns(
  deps: PolicyCheckDeps,
  target: SandboxTarget & { readonly sandboxId: string },
  frame: PolicyCheckFrame,
  input: PolicyInput,
  named: PolicyDecision,
): Promise<PolicyDecision> {
  if (!decidedAcrossRuns(input.tool) || named.effect === "deny") return named;
  const loaded = await loadActiveRuns(deps.db, deps.runContext, target, {
    startedBy: input.tool.name === SAVE_SHARED_FILES_TOOL,
  });
  if (!loaded.ok) {
    const message = "Too many active runs in this sandbox; try again.";
    return { effect: "deny", risk: named.risk, reasons: [denyReason("run_not_active", message)] };
  }
  const { combined, siblings } = await decideAcrossRuns(
    { runId: frame.run_id, decision: named },
    loaded.runs,
    async (run) => {
      const siblingInput = policyInputFor(
        target,
        run,
        input.tool,
        frame.tool_call_id,
        input.input,
        // As the wire's own input: the engine applies the team's real exposure (its state); a
        // built-in ignores it.
        { enforcementPoint: "sandbox", exposure: "all", place: input.context.place },
      );
      // The proxy's Kaiju connector guard, per run (kaiju-mcp/service.ts); a no-op for built-ins.
      return guardKaijuAdmin(await deps.engine.decide(siblingInput), {
        tool: input.tool,
        input: siblingInput,
        evalRun: run.skillEval === true,
        now: new Date(),
      });
    },
  );
  if (combined.effect !== "require_approval" || named.effect === "require_approval") return named;
  const strict = siblings.find((d) => d.effect !== "allow");
  const message =
    "Another conversation of yours is running in this sandbox, and under its settings this call " +
    `needs your approval: ${combined.reason.message}`;
  return {
    effect: "require_approval",
    risk: named.risk,
    reasons: [{ ...combined.reason, message: message.slice(0, 1000) }],
    expires_at:
      strict?.effect === "require_approval"
        ? strict.expires_at
        : new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
  };
}

/** The connection a `policy.check` came from. */
export type PolicyCheckTarget = SandboxTarget & {
  /** The connection's sandbox: MCP and server-run calls are decided under all of its active runs. */
  readonly sandboxId: string;
  readonly connectionId: string;
  /** The sandbox announced `file_edits` (KOBE-493: the viewed-file guard denies, else asks). */
  readonly fileEdits?: boolean;
};

/** One call being decided: what every outcome below needs. */
interface Deciding {
  readonly deps: PolicyCheckDeps;
  readonly target: PolicyCheckTarget;
  readonly frame: PolicyCheckFrame;
  readonly mayRecordDenied: () => boolean;
  /** A skill eval's run (KOBE-325). */
  readonly evalRun: boolean;
}

type Decided = Extract<Evaluated, { readonly decision: PolicyDecision }>;

/** A refusal: `policy.denied` (budgeted), a skipped action (scheduled runs) and the deny frame. */
async function refuse(
  d: Pick<Deciding, "deps" | "target" | "frame" | "mayRecordDenied">,
  risk: PolicyDecision["risk"],
  reasons: readonly PolicyReason[],
  message: string,
): Promise<Deny> {
  await recordDenied(d.deps, d.target.teamId, d.frame, reasons, d.mayRecordDenied);
  await recordSkipped(d.deps, d.target.teamId, d.frame, risk, reasons);
  return denyFrame(d.frame, reasons, message);
}

function allowFrame(
  frame: PolicyCheckFrame,
  reasons: readonly PolicyReason[],
  approval?: Allow["approval"],
): Allow {
  return {
    v: 1,
    type: "policy.result",
    request_id: frame.request_id,
    run_id: frame.run_id,
    tool_call_id: frame.tool_call_id,
    decision: "allow",
    reasons: [...reasons],
    ...(approval === undefined ? {} : { approval }),
  };
}

/**
 * The engine's decision through the server's own guards, and for MCP and server-run tools under
 * every active run.
 */
async function guardedDecision(d: Deciding, evaluated: Decided): Promise<PolicyDecision> {
  const { deps, target, frame } = d;
  // KOBE-493: Pi write/edit never change the member's viewed file directly, in any mode.
  const { viewedPath } = evaluated;
  const viewedGuarded = guardViewedFile(evaluated.decision, {
    tool: evaluated.input.tool,
    input: frame.input,
    viewedPath,
    canPropose:
      viewedPath !== undefined &&
      proposeAvailable(evaluated.input.agent, target.fileEdits === true, viewedPath),
    now: new Date(),
  });
  // KOBE-848: editor_run / editor_read only on the member's open .py file, in any mode.
  const editorGuarded = guardEditorFile(viewedGuarded, {
    tool: evaluated.input.tool,
    input: frame.input,
    viewedPath,
  });
  // KOBE-619: Kaiju admin tools only for a person who may use them now; writes ask in every mode.
  const guarded = await guardKaijuAdminCall(
    deps.db,
    target,
    guardKaijuAdmin(editorGuarded, {
      tool: evaluated.input.tool,
      input: evaluated.input,
      evalRun: d.evalRun,
      now: new Date(),
    }),
    evaluated.input.tool,
    frame.input,
  );
  // KOBE-762: a git host tool only with a connection, role and Site that allow it now.
  const gitGuarded = await guardGitToolCall(
    deps.db,
    {
      teamId: target.teamId,
      userId: target.userId,
      sandboxId: target.sandboxId,
      ...(d.evalRun ? { evalThreadId: frame.thread_id } : {}),
    },
    guarded,
    evaluated.input.tool,
    frame.input,
  );
  // KOBE-1119: Pi's resource tools only for a connector of this run that has resources on.
  const resourceGuarded = await guardResourceToolCall(
    deps.db,
    target,
    frame.run_id,
    gitGuarded,
    evaluated.input.tool,
    frame.input,
  );
  // KOBE-777/800: an MCP or server-run call under every active run of the sandbox.
  return acrossSandboxRuns(deps, target, frame, evaluated.input, resourceGuarded);
}

/**
 * An allowed call: a remembered approval is recorded first (last used, audit, tool card; a rule
 * revoked meanwhile, or a failed record, denies the call instead), a Dangerous allow is audited,
 * and a file tool links its thread to the path.
 */
async function allowOutcome(
  d: Deciding,
  input: PolicyInput,
  decision: Extract<PolicyDecision, { effect: "allow" }>,
): Promise<PolicyResultFrame> {
  const { deps, target, frame, evalRun } = d;
  const rule = appliedUserRule(decision);
  // A skill eval (KOBE-325) is measured on team and site rules only, the same for every
  // starter: a remembered approval doesn't apply, and without it the call would ask.
  if (rule !== undefined && evalRun) {
    const reasons = [
      EVAL_NO_PROMPT,
      ...decision.reasons.filter((r) => r.code !== "user_allow_rule"),
    ];
    return await refuse(d, decision.risk, reasons, EVAL_NO_PROMPT.message);
  }
  // An admin's Dangerous agent allowed it (AC1): audited before the call runs; a skill eval
  // never runs on it (defence in depth: the context source never sets it there), and a failed
  // audit write denies the call.
  if (appliedDangerousMode(decision) !== undefined) {
    if (evalRun) return await refuse(d, decision.risk, [EVAL_NO_PROMPT], EVAL_NO_PROMPT.message);
    try {
      await recordDangerousApplied(deps.db, {
        teamId: target.teamId,
        userId: target.userId,
        runId: frame.run_id,
        agentId: input.agent.agent_id,
        agentVersion: input.agent.version,
        toolCallId: frame.tool_call_id,
        tool: frame.tool,
        enforcementPoint: "sandbox",
      });
    } catch (err) {
      logger.error({ err, runId: frame.run_id }, "dangerous mode audit failed; call denied");
      const message = "The call could not be audited, so it was denied.";
      return denyFrame(frame, [denyReason("policy_error", message)], message);
    }
  }
  if (rule?.rule_id !== undefined) {
    const recorded = await recordRuleApplied(deps.db, {
      teamId: target.teamId,
      userId: target.userId,
      runId: frame.run_id,
      toolCallId: frame.tool_call_id,
      tool: frame.tool,
      ruleId: rule.rule_id,
      enforcementPoint: "sandbox",
      runMaxEvents: deps.runMaxEvents,
      announce: true,
    });
    if (!recorded) {
      const message = "The remembered approval for this call was revoked; it was denied.";
      return denyFrame(frame, [denyReason("policy_error", message)], message);
    }
  }
  if (!evalRun) await recordFileLink(deps, target, frame, input.tool.source);
  return allowFrame(frame, decision.reasons);
}

/**
 * A call that needs approval: denied where nobody can answer (scheduled or auto runs, skill
 * evals), handed to the tool's own frame handler for a server-approved tool (CM6), else the
 * member is asked through the broker while the sandbox waits.
 */
async function askOutcome(
  d: Deciding,
  input: PolicyInput,
  decision: Extract<PolicyDecision, { effect: "require_approval" }>,
  asking: {
    readonly signal: AbortSignal;
    readonly onPending: (pending: { approvalId: string; expiresAt: string }) => void;
    readonly onDeferred: (() => void) | undefined;
  },
): Promise<PolicyResultFrame> {
  const { deps, target, frame } = d;
  // Defence in depth (the engine never asks here): nobody can answer a scheduled or auto run,
  // so no approval row is created for it and the sandbox is not left waiting.
  const never = neverPromptReason(input);
  if (never !== undefined) {
    return await refuse(d, decision.risk, [never, ...decision.reasons], never.message);
  }
  // A skill eval's run (KOBE-325) never asks either, whatever mode the floor clamped it to: the
  // call is denied and recorded (its `no_denied_tools` check reads the denial).
  if (d.evalRun) {
    return await refuse(
      d,
      decision.risk,
      [EVAL_NO_PROMPT, ...decision.reasons],
      EVAL_NO_PROMPT.message,
    );
  }
  if (SERVER_APPROVED_TOOLS.has(frame.tool) && asking.onDeferred !== undefined) {
    // CM6: the approval binds the server's canonical input; the frame handler asks for it.
    asking.onDeferred();
    return allowFrame(frame, decision.reasons);
  }
  const outcome = await deps.approvals.request(
    {
      teamId: target.teamId,
      userId: target.userId,
      connectionId: target.connectionId,
      runId: frame.run_id,
      threadId: frame.thread_id,
      toolCallId: frame.tool_call_id,
      tool: frame.tool,
      input: frame.input,
      decision,
      signal: asking.signal,
    },
    asking.onPending,
  );
  if (outcome.decision === "allow") {
    await recordFileLink(deps, target, frame, input.tool.source);
    return allowFrame(frame, outcome.reasons, outcome.approval);
  }
  await recordDenied(deps, target.teamId, frame, outcome.reasons, d.mayRecordDenied);
  return denyFrame(frame, outcome.reasons, outcome.message);
}

/**
 * Decides one call. Never throws: any failure is a deny. `onPending` sends `policy.pending` when a
 * human is asked (the sandbox keeps waiting until `policy.result`).
 */
export async function decidePolicyCheck(
  deps: PolicyCheckDeps,
  target: PolicyCheckTarget,
  frame: PolicyCheckFrame,
  signal: AbortSignal,
  onPending: (pending: { approvalId: string; expiresAt: string }) => void,
  mayRecordDenied: () => boolean = () => true,
  onDeferred?: () => void,
): Promise<PolicyResultFrame> {
  // KOBE-854: count the decision by tool source and outcome (never the tool's name).
  const seen: ToolCallSeen = { kind: "unknown", asked: false, failed: false };
  const result = await decideCounted(
    deps,
    target,
    frame,
    signal,
    (pending) => {
      seen.asked = true;
      onPending(pending);
    },
    mayRecordDenied,
    onDeferred,
    seen,
  );
  kaijuMetrics.toolCalls.inc({ kind: seen.kind, outcome: toolCallOutcome(result, seen) });
  return result;
}

interface ToolCallSeen {
  kind: string;
  asked: boolean;
  failed: boolean;
}

/** allowed | denied (by rule) | approved | rejected (a member was asked: `policy.pending`) | error. */
function toolCallOutcome(result: PolicyResultFrame, seen: ToolCallSeen): string {
  if (seen.failed) return "error";
  if (result.decision === "allow") return seen.asked ? "approved" : "allowed";
  return seen.asked ? "rejected" : "denied";
}

async function decideCounted(
  deps: PolicyCheckDeps,
  target: PolicyCheckTarget,
  frame: PolicyCheckFrame,
  signal: AbortSignal,
  onPending: (pending: { approvalId: string; expiresAt: string }) => void,
  mayRecordDenied: () => boolean,
  onDeferred: (() => void) | undefined,
  seen: ToolCallSeen,
): Promise<PolicyResultFrame> {
  try {
    const evaluated = await evaluateWithRetry(deps, target, frame);
    if (!("reason" in evaluated)) seen.kind = evaluated.input.tool.source;
    if ("reason" in evaluated) {
      const input = evaluated.reason;
      if (input.code === "unknown_tool") {
        return await refuse(
          { deps, target, frame, mayRecordDenied },
          "destructive",
          [input],
          input.message,
        );
      }
      const message = `${input.message} The tool call was denied.`;
      return denyFrame(frame, [{ ...input, message }], message);
    }
    // A skill eval's run (KOBE-325) never reads or writes the member's memory or projects: an eval
    // measures the skill alone and leaves nothing behind in the member's own state.
    const kind = await evalThreadKind(deps.db, target.teamId, frame.thread_id);
    const evalRun = kind.eval;
    const d: Deciding = { deps, target, frame, mayRecordDenied, evalRun };
    const decision = await guardedDecision(d, evaluated);
    if (evalRun && evalIsolatedCall(frame.tool, frame.input)) {
      return await refuse(d, decision.risk, [EVAL_ISOLATED], EVAL_ISOLATED.message);
    }
    if (kind.scenario && connectorWrite(evaluated.input.tool)) {
      return await refuse(
        d,
        decision.risk,
        [SCENARIO_CONNECTOR_WRITE],
        SCENARIO_CONNECTOR_WRITE.message,
      );
    }
    if (decision.effect === "allow") {
      if (isSharedFileTool(frame.tool) && onDeferred !== undefined) {
        onDeferred();
        return allowFrame(frame, decision.reasons);
      }
      return await allowOutcome(d, evaluated.input, decision);
    }
    if (decision.effect === "deny") {
      const message = decision.reasons[0]?.message ?? "Denied by policy.";
      return await refuse(d, decision.risk, decision.reasons, message);
    }
    return await askOutcome(d, evaluated.input, decision, { signal, onPending, onDeferred });
  } catch (err) {
    seen.failed = true;
    logger.error({ err, runId: frame.run_id, tool: frame.tool }, "policy.check denied on error");
    return denyFrame(
      frame,
      [],
      "Policy could not be evaluated, so the call was denied. Try again.",
    );
  }
}

/**
 * Decides a call again for the server's own handler of a {@link SERVER_APPROVED_TOOLS} tool, as it
 * stands now and with every guard of the policy check, sibling runs included (KOBE-1212). The
 * handler asks right before it changes anything, so a deny rule added while the card was open stops
 * an approved call, and it asks for the card itself unless a rule allows the call. Nothing is
 * recorded here. `require_approval` only where a person can be asked; every failure is a deny.
 */
export async function decideServerCall(
  deps: PolicyCheckDeps,
  target: PolicyCheckTarget,
  call: Pick<PolicyCheckFrame, "run_id" | "thread_id" | "tool_call_id" | "tool"> & {
    /** As the frame's schema parsed it from JSON. */
    readonly input: object;
  },
  /** Where a shared file call acts: the rule that allows it then names the place that is saved to. */
  place?: SavePlace,
): Promise<PolicyDecision> {
  const { run_id, thread_id, tool_call_id, tool, input } = call;
  const frame: PolicyCheckFrame = {
    v: 1,
    type: "policy.check",
    request_id: tool_call_id,
    run_id,
    thread_id,
    tool_call_id,
    tool,
    input: input as JsonObject,
  };
  const denied = (reasons: PolicyReason[]): PolicyDecision => ({
    effect: "deny",
    risk: builtinToolDescriptor(tool)?.risk ?? "destructive",
    reasons,
  });
  try {
    const evaluated = await evaluateWithRetry(deps, target, frame, place);
    if ("reason" in evaluated) return denied([evaluated.reason]);
    const { eval: evalRun } = await evalThreadKind(deps.db, target.teamId, thread_id);
    if (evalRun) return denied([EVAL_ISOLATED]);
    const decision = await guardedDecision(
      { deps, target, frame, mayRecordDenied: () => false, evalRun },
      evaluated,
    );
    const never = neverPromptReason(evaluated.input);
    return decision.effect === "require_approval" && never !== undefined
      ? denied([never, ...decision.reasons])
      : decision;
  } catch (err) {
    logger.error({ err, runId: run_id, tool }, "policy re-check failed; call denied");
    return denied([denyReason("policy_error", "Policy could not be evaluated. Try again.")]);
  }
}
