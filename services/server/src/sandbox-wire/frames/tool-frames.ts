import { type NotebookExecuteFrame } from "@kaiju/protocol/sandbox-wire";
import type { AllowedArtifactCalls } from "../../artifacts/allowed.js";
import type { RecalledItems } from "../../memory/recalled.js";
import { fileEditProposeSpec } from "../file-edit-propose.js";
import { editorReadSpec } from "../editor-read.js";
import { fileOpenSpec } from "../file-open.js";
import type { InFlight, ToolFrameSpecs } from "../gated-frame.js";
import type { NestedChecks } from "../nested-checks.js";
import { notebookRunSpec } from "../notebook-run.js";
import { decideServerCall } from "../policy-check.js";
import { projectCommitSpec } from "../project-commit.js";
import { sharedFilesSpec } from "../shared-files.js";
import { skillDraftSaveSpec } from "../skill-draft-save.js";
import { skillDraftToolSpec } from "../skill-draft-tool.js";
import { agentDraftToolSpec } from "../agent-draft-tool.js";
import { askCreateSpec, askPollSpec, type AskUserConnection } from "../ask-user.js";
import type { CommandOutcome } from "../types.js";
import { artifactPutSpec, fileShareSpec } from "./artifacts-files.js";
import { memoryPutSpec, memoryReadSpec, memoryShowSpec } from "./memory.js";
import type { ConnectionPort } from "./port.js";

/** What one connection lends its tool frames beyond the port. */
export interface ToolFrameDeps {
  readonly port: ConnectionPort;
  /** In-flight counters, one per kind (memory: one for all three kinds). */
  readonly inFlight: {
    readonly artifacts: InFlight;
    readonly fileShares: InFlight;
    readonly memory: InFlight;
    readonly skillDrafts: InFlight;
    /** KOBE-962: the agent's draft tool calls (a test prompt waits for its reply). */
    readonly skillDraftTools: InFlight;
    /** KOBE-1034: the agent draft tool calls (a test prompt waits for its reply). */
    readonly agentDraftTools: InFlight;
    readonly fileEdits: InFlight;
    /** KOBE-1211: shared file changes, each waiting for its approval. */
    readonly sharedFiles: InFlight;
    /** KOBE-1169: `ask.create` and held `ask.poll` frames together. */
    readonly asks: InFlight;
  };
  readonly allowed: Pick<AllowedArtifactCalls, "ruleAllowed">;
  readonly recalled: RecalledItems;
  /** The calls made inside scripts: a question of an ended script is not asked (KOBE-1076). */
  readonly nested: Pick<NestedChecks, "askEnded" | "scriptSignal">;
  /** Projects with an agent commit waiting for approval on this connection. */
  readonly pendingCommits: Set<string>;
  /** Aborts pending approvals (memory, commits) when the connection ends. */
  readonly signal: AbortSignal;
  /** The agent's hello capabilities (KOBE-767). */
  hasCapability?(name: string): boolean;
  /** Sends a `notebook.execute` on this connection and resolves with its answer. */
  notebookExecute(frame: NotebookExecuteFrame, timeoutMs: number): Promise<CommandOutcome>;
  /** KOBE-848: a variables snapshot of the thread's kernel on this connection (`editor_read`). */
  notebookInspect(threadId: string, timeoutMs: number, waitMs: number): Promise<CommandOutcome>;
}

/** Every tool frame kind's spec for one connection; dispatched only through the gate. */
export function toolFrameSpecs(d: ToolFrameDeps): ToolFrameSpecs {
  const { port } = d;
  const { ctx, target } = port;
  const memory = { port, inFlight: d.inFlight.memory, recalled: d.recalled, signal: d.signal };
  const asks: AskUserConnection = {
    db: ctx.db,
    target,
    ...(ctx.questions ? { waiters: ctx.questions } : {}),
    signal: d.signal,
    inFlight: d.inFlight.asks,
    nested: d.nested,
    log: port.log,
    send: (out) => port.send(out),
  };
  const caller = { ...target, sandboxId: port.sandboxId, connectionId: port.connectionId };
  return {
    "artifact.put": artifactPutSpec(port, d.inFlight.artifacts),
    "file.share": fileShareSpec(port, d.inFlight.fileShares),
    "memory.put": memoryPutSpec(memory),
    "memory.read": memoryReadSpec(memory),
    "memory.show": memoryShowSpec(memory),
    "project.commit": projectCommitSpec({
      deps: ctx.projectCommits,
      target,
      connectionId: port.connectionId,
      ruleAllowed: (frame) => d.allowed.ruleAllowed(frame.run_id, frame.tool_call_id),
      decide: (frame) => decideServerCall(ctx.policy, caller, frame),
      pending: d.pendingCommits,
      signal: d.signal,
      hasCapability: (name) => d.hasCapability?.(name) === true,
      send: (out) => port.send(out),
    }),
    "shared_files.change": sharedFilesSpec({
      deps: ctx.projectCommits,
      target,
      connectionId: port.connectionId,
      decide: (frame, place) => decideServerCall(ctx.policy, caller, frame, place),
      mounts: ctx.projectMounts,
      inFlight: d.inFlight.sharedFiles,
      signal: d.signal,
      scriptSignal: (runId, toolCallId) => d.nested.scriptSignal(runId, toolCallId),
      send: (out) => port.send(out),
    }),
    "file.edit_propose": fileEditProposeSpec({
      db: ctx.db,
      target,
      ...(ctx.fileEditBases ? { bases: ctx.fileEditBases } : {}),
      runMaxEvents: ctx.tuning.runMaxEvents,
      runMaxBytes: ctx.tuning.runMaxBytes,
      inFlight: d.inFlight.fileEdits,
      log: port.log,
      send: (out) => port.send(out),
    }),
    "file.open": fileOpenSpec({
      db: ctx.db,
      target,
      runMaxEvents: ctx.tuning.runMaxEvents,
      log: port.log,
      send: (out) => port.send(out),
    }),
    "notebook.run": notebookRunSpec({
      db: ctx.db,
      target,
      files: ctx.notebooks,
      log: port.log,
      auditEditor: (t, e) => ctx.auditEditor(t, e),
      execute: (frame, timeoutMs) => d.notebookExecute(frame, timeoutMs),
      send: (out) => port.send(out),
    }),
    "editor.read": editorReadSpec({
      db: ctx.db,
      target,
      log: port.log,
      auditEditor: (t, e) => ctx.auditEditor(t, e),
      inspect: (threadId, timeoutMs, waitMs) => d.notebookInspect(threadId, timeoutMs, waitMs),
      send: (out) => port.send(out),
    }),
    "skill.draft_save": skillDraftSaveSpec({
      ctx,
      target,
      sandboxId: port.sandboxId,
      log: port.log,
      inFlight: d.inFlight.skillDrafts,
      send: (out) => port.send(out),
    }),
    "skill.draft_tool": skillDraftToolSpec({
      ctx,
      target,
      sandboxId: port.sandboxId,
      log: port.log,
      inFlight: d.inFlight.skillDraftTools,
      send: (out) => port.send(out),
    }),
    "ask.create": askCreateSpec(asks),
    "ask.poll": askPollSpec(asks),
    "agent.draft_tool": agentDraftToolSpec({
      ctx,
      target,
      sandboxId: port.sandboxId,
      log: port.log,
      inFlight: d.inFlight.agentDraftTools,
      send: (out) => port.send(out),
    }),
  };
}
