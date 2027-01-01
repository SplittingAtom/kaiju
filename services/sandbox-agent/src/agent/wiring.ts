import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import type { SandboxToServerFrame, ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { ArtifactBroker } from "../tools/broker.js";
import { AskBroker } from "../tools/ask-broker.js";
import { toolsError } from "../tools/channel.js";
import { FileEditBroker } from "../tools/file-edit-broker.js";
import { FileOpenBroker } from "../tools/file-open-broker.js";
import { MemoryBroker } from "../tools/memory-broker.js";
import { NotebookBroker } from "../tools/notebook-broker.js";
import { ProjectCommitBroker } from "../tools/project-commit-broker.js";
import { FileShareBroker } from "../tools/share-broker.js";
import { SharedFilesBroker } from "../tools/shared-files-broker.js";
import { SkillDraftBroker } from "../tools/skill-draft-broker.js";
import { SkillDraftToolBroker } from "../tools/skill-draft-tool-broker.js";
import { AgentDraftToolBroker } from "../tools/agent-draft-tool-broker.js";
import type { Capabilities } from "./capabilities.js";
import type { AgentDeps } from "./deps.js";

/** The agent's kaiju-tools brokers, one per tool family (`tools/*-broker.ts`). */
export interface ToolBrokers {
  readonly artifacts: ArtifactBroker;
  readonly shares: FileShareBroker;
  readonly commits: ProjectCommitBroker;
  /** KOBE-1211: `save_shared_files` and `delete_shared_files`. */
  readonly sharedFiles: SharedFilesBroker;
  readonly skillDrafts: SkillDraftBroker;
  /** KOBE-962: the agent skill draft tools. */
  readonly draftTools: SkillDraftToolBroker;
  /** KOBE-1034: the agent draft tools. */
  readonly agentDraftTools: AgentDraftToolBroker;
  readonly fileEdits: FileEditBroker;
  readonly fileOpens: FileOpenBroker;
  readonly notebooks: NotebookBroker;
  readonly memory: MemoryBroker;
  /** KOBE-1170: `ask_user`. */
  readonly asks: AskBroker;
}

export interface ToolBrokerWiring {
  /** Send a frame on the wire now; false when it is not ready. */
  readonly send: (frame: SandboxToServerFrame) => boolean;
  /** Whether the run may commit its project (KOBE-580: `run.start.project.access` is `write`). */
  readonly canCommit: (runId: string) => boolean;
}

/** The brokers, wired to the wire and to workspace sync as `deps` provides it. */
export function createToolBrokers(deps: AgentDeps, wiring: ToolBrokerWiring): ToolBrokers {
  const { config } = deps;
  const send = wiring.send;
  const artifacts = new ArtifactBroker({ send: (frame) => send(frame) });
  const fileEdits = new FileEditBroker({ send: (frame) => send(frame) });
  const memory = new MemoryBroker({ send: (frame) => send(frame) });
  const pushPath = deps.workspace?.pushPath?.bind(deps.workspace);
  const shares = new FileShareBroker({
    root: config.workspaceDir,
    send: (frame) => send(frame),
    pushPath: pushPath ?? (() => Promise.reject(new Error("workspace sync is not available"))),
  });
  const pushAll = deps.workspace?.pushAll?.bind(deps.workspace);
  const commits = new ProjectCommitBroker({
    send: (frame) => send(frame),
    push: pushAll ?? (() => Promise.reject(new Error("workspace sync is not available"))),
    canCommit: (runId) => wiring.canCommit(runId),
  });
  const pullNow = deps.workspace?.pullNow?.bind(deps.workspace);
  const sharedFiles = new SharedFilesBroker({
    send: (frame) => send(frame),
    push: pushAll ?? (() => Promise.reject(new Error("workspace sync is not available"))),
    pull: pullNow ?? (() => Promise.resolve()),
  });
  const fileOpens = new FileOpenBroker({
    root: config.workspaceDir,
    send: (frame) => send(frame),
    pushPath,
  });
  const notebooks = new NotebookBroker({
    root: config.workspaceDir,
    send: (frame) => send(frame),
    pushPath,
  });
  const skillDrafts = new SkillDraftBroker({
    root: config.workspaceDir,
    send: (frame) => send(frame),
    pushPath: pushPath ?? (() => Promise.reject(new Error("workspace sync is not available"))),
  });
  const draftTools = new SkillDraftToolBroker({ send: (frame) => send(frame) });
  const agentDraftTools = new AgentDraftToolBroker({ send: (frame) => send(frame) });
  const asks = new AskBroker({ send: (frame) => send(frame) });
  return {
    asks,
    artifacts,
    shares,
    commits,
    sharedFiles,
    skillDrafts,
    draftTools,
    agentDraftTools,
    fileEdits,
    fileOpens,
    notebooks,
    memory,
  };
}

/** One kaiju-tools request to the broker of its op, or `not_allowed` when this agent lacks it. */
export function routeToolsRequest(
  tools: ToolBrokers,
  caps: Capabilities,
  threadId: string,
  runId: string | undefined,
  request: KaijuToolsRequest,
  reply: (response: KaijuToolsResponse) => void,
): void {
  if (request.op === "memory.put" || request.op === "memory.read" || request.op === "memory.show") {
    if (caps.memory) tools.memory.request(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "memory is not available"));
    return;
  }
  if (request.op === "project.commit") {
    if (caps.projectCommits) {
      tools.commits.commit(threadId, runId, request, reply);
    } else reply(toolsError(request.id, "not_allowed", "project commits are not available"));
    return;
  }
  if (request.op === "shared.files") {
    if (caps.sharedFileTools) tools.sharedFiles.request(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "saving shared files is not available"));
    return;
  }
  if (request.op === "notebook.run") {
    if (caps.notebookTools) tools.notebooks.run(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "notebooks are not available"));
    return;
  }
  if (request.op === "editor.read") {
    if (caps.notebookTools) tools.notebooks.read(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "notebooks are not available"));
    return;
  }
  if (request.op === "file.edit_propose") {
    if (caps.fileEdits) tools.fileEdits.propose(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "file edits are not available"));
    return;
  }
  if (request.op === "file.open") {
    if (caps.fileEdits) tools.fileOpens.open(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "opening files is not available"));
    return;
  }
  if (request.op === "skill.draft_save") {
    if (caps.skillDrafts) tools.skillDrafts.save(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "skill drafts are not available"));
    return;
  }
  if (request.op === "skill.draft_tool") {
    if (caps.skillDraftTools) tools.draftTools.request(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "skill draft tools are not available"));
    return;
  }
  if (request.op === "agent.draft_tool") {
    if (caps.agentDraftTools) tools.agentDraftTools.request(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "agent draft tools are not available"));
    return;
  }
  if (request.op === "ask.create" || request.op === "ask.poll") {
    if (caps.askUser) tools.asks.request(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "ask_user is not available"));
    return;
  }
  if (request.op === "file.share") {
    if (caps.files) tools.shares.share(threadId, runId, request, reply);
    else reply(toolsError(request.id, "not_allowed", "file sharing is not available"));
    return;
  }
  tools.artifacts.put(threadId, runId, request, reply);
}

/** A broker's result frame from the server to that broker; false when `frame` is none of them. */
export function routeToolResult(tools: ToolBrokers, frame: ServerToSandboxFrame): boolean {
  switch (frame.type) {
    case "artifact.result":
      tools.artifacts.onResult(frame);
      return true;
    case "file.share_result":
      tools.shares.onResult(frame);
      return true;
    case "project.commit_result":
      tools.commits.onResult(frame);
      return true;
    case "shared_files.result":
      tools.sharedFiles.onResult(frame);
      return true;
    case "skill.draft_save_result":
      tools.skillDrafts.onResult(frame);
      return true;
    case "skill.draft_tool_result":
      tools.draftTools.onResult(frame);
      return true;
    case "agent.draft_tool_result":
      tools.agentDraftTools.onResult(frame);
      return true;
    case "file.edit_propose_result":
      tools.fileEdits.onResult(frame);
      return true;
    case "file.open_result":
      tools.fileOpens.onResult(frame);
      return true;
    case "notebook.run_result":
      tools.notebooks.onResult(frame);
      return true;
    case "editor.read_result":
      tools.notebooks.onReadResult(frame);
      return true;
    case "memory.result":
      tools.memory.onResult(frame);
      return true;
    case "ask.create_result":
    case "ask.poll_result":
      tools.asks.onResult(frame);
      return true;
    default:
      return false;
  }
}
