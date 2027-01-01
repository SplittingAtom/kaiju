import type { KaijuDatabase } from "@kaiju/db";
import type { ServerDepsOptions } from "../deps-options.js";
import { createAgentDraftAgentTools } from "../agents/drafts/agent-tools/index.js";
import { createOrbitAgentTools } from "../agents/eval/agent-tools.js";
import { createScenarioAgentTools } from "../agents/scenarios/agent-tools.js";
import { logger } from "../logger.js";
import { createNotebookFiles } from "../notebooks/files.js";
import { createProjectMounts } from "../projects/mounts.js";
import { createFileEditBases } from "../sandbox-wire/file-edit-bases.js";
import { createSkillDraftAgentTools } from "../skills/drafts/agent-tools/index.js";
import { createSkillDraftTool } from "../skills/drafts/tool.js";
import { DEFAULT_UPLOAD_SETTINGS } from "../uploads/settings.js";
import type { PolicyParts } from "./policy.js";
import type { ServerDeps } from "./types.js";

export type WorkspaceToolParts = Pick<
  ServerDeps,
  | "projectMounts"
  | "skillDraftTool"
  | "skillDraftAgentTools"
  | "agentDraftAgentTools"
  | "notebookFiles"
  | "fileEditBases"
>;

/**
 * Tools that work on members' workspaces (KOBE-1109: from createServerDeps, unchanged).
 * `startup/server.ts` binds their workspace store later; the draft tools' test prompts are bound
 * to the run orchestrator once it exists.
 */
export function createWorkspaceToolParts(
  options: ServerDepsOptions,
  db: KaijuDatabase["db"],
  policy: Pick<PolicyParts, "policyEngine" | "toolRegistry">,
  serverCallClient: Parameters<typeof createAgentDraftAgentTools>[1]["serverCalls"],
): WorkspaceToolParts {
  const runMaxEvents = options.sandboxWire?.tuning?.runMaxEvents;
  // Project files in members' workspaces (KOBE-162); `startup/server.ts` binds the workspace store later.
  const projectMounts = createProjectMounts(
    db,
    logger,
    (options.uploads ?? DEFAULT_UPLOAD_SETTINGS).markedFoldersMaxBytes,
  );
  const skillDraftTool = createSkillDraftTool(db, {
    ...(runMaxEvents === undefined ? {} : { runMaxEvents }),
  });
  // The agent's skill draft tools (KOBE-962); test prompts submit through the orchestrator.
  const skillDraftAgentTools = createSkillDraftAgentTools(db, {
    blobs: options.blobs,
    ...(runMaxEvents === undefined ? {} : { runMaxEvents }),
  });
  // The agent draft tools (KOBE-1034): the dry run decides through the same policy engine and
  // calls the gateway (purpose agent_dry_run); test prompts submit through the orchestrator.
  const agentDraftAgentTools = createAgentDraftAgentTools(db, {
    engine: policy.policyEngine,
    registry: policy.toolRegistry,
    serverCalls: serverCallClient,
  });
  // KOBE-1039: `run_agent_scenarios` estimates (the member runs it from the card); reads list them.
  agentDraftAgentTools.use({ scenarios: createScenarioAgentTools(db) });
  // KOBE-1038: `run_agent_orbit` answers the Orbit decision and estimate; without an evaluator
  // (no runner) there is none. The server's startup binds it again with the EvalRunner.
  agentDraftAgentTools.use({ orbit: createOrbitAgentTools(db, undefined) });
  // Notebooks (KOBE-464): `run_python` and the member's runs read cells and save outputs here.
  const notebookFiles = createNotebookFiles(db, {
    teamQuotaDefaultBytes: (options.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultQuotaBytes,
  });
  const fileEditBases = createFileEditBases(options.blobs);
  return {
    projectMounts,
    skillDraftTool,
    skillDraftAgentTools,
    agentDraftAgentTools,
    notebookFiles,
    fileEditBases,
  };
}
