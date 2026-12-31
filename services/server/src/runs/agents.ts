import { resolveDraftAgent, resolvePinnedAgent } from "../agents/versions.js";
import { readApprovalFloor, strictestApprovalMode } from "../policy/approval-floor.js";
import {
  resolveEffective,
  resolveSkills,
  type Omission,
  type SkillRef,
} from "../resolver/resolve.js";
import { agentCodemode, agentSkills } from "@kaiju/agent-file";
import { CODEMODE_TOOL } from "@kaiju/protocol";
import { bundleRefsWithGaps } from "../skills/materialize.js";
import { runSkillRefs } from "../skills/detect.js";
import {
  buildResolveInput,
  loadRequiredSkillFacts,
  loadSkillFacts,
  loadTeamFacts,
  type SkillFacts,
} from "./resolver-input.js";
import type { AgentScope, KaijuTx } from "@kaiju/db";
import {
  buildRunMcp,
  connectedConnectorNames,
  loadTeamConnectorRows,
  loadUserGrantFacts,
  loadUsableSiteKeys,
  offersBuiltin,
} from "./run-mcp.js";
import { loadRunResourceFacts } from "./run-mcp-resources.js";
import type { AgentResolution, AgentResolutionInput, RunAgentResolver } from "./seams.js";
import { connectorsOffIn } from "../connectors/thread-connectors.js";
import { gateConnectorSkills } from "./connector-skill-gate.js";
import { gitRunServer } from "../git-tools/run.js";
import { kaijuRunServer } from "../kaiju-mcp/run.js";
import { loadKaijuBuiltinAndName } from "../kaiju-mcp/access.js";
import { hiddenBuiltins } from "../policy/agent-allow.js";

/** The skill facts of a test chat's run: its draft as the agent's only skill, nothing else. */
/**
 * Whether a run may use the Workspace's git connections (KOBE-762): not a skill eval or test chat,
 * not a single-skill run and not a grantless run (they use none of the member's grants either).
 */
function gitEligible(input: {
  readonly skillEval?: unknown;
  readonly skillTest?: unknown;
  readonly onlySkill?: unknown;
  readonly noPersonalGrants?: unknown;
}): boolean {
  return (
    input.skillEval === undefined &&
    input.skillTest === undefined &&
    input.onlySkill === undefined &&
    input.noPersonalGrants === undefined
  );
}

const onlySkillFacts = (ref: SkillRef): SkillFacts => ({
  agent: [ref],
  agentCatalog: [],
  agentOmissions: [],
  user: [],
  agentUnapproved: [],
  agentSuspended: [],
  userUnapproved: [],
  userSuspended: [],
  required: [],
  requiredOmissions: [],
  offered: [],
  offeredOmissions: [],
  blockedHashes: [],
});

/** A skill eval's baseline (KOBE-325, SK25): no Required, agent-named, offered or personal skill. */
const NO_SKILL_FACTS: SkillFacts = {
  agent: [],
  agentCatalog: [],
  agentOmissions: [],
  user: [],
  agentUnapproved: [],
  agentSuspended: [],
  userUnapproved: [],
  userSuspended: [],
  required: [],
  requiredOmissions: [],
  offered: [],
  offeredOmissions: [],
  blockedHashes: [],
};

const unavailableOmissions = (names: readonly string[]): Omission[] =>
  names.map((name) => ({ kind: "skill", name, reason: "unavailable" }));

/**
 * A run with no agent (review S6): the team's Required skills (SK27 step 1) and their notices,
 * materialized and recorded like an agent's. Empty when the team has none.
 */
async function requiredOnly(
  tx: KaijuTx,
  input: AgentResolutionInput,
): Promise<Pick<Extract<AgentResolution, { ok: true }>, "config" | "omissions" | "skillRefs">> {
  const owner = { teamId: input.teamId, userId: input.ownerUserId };
  const facts = await loadRequiredSkillFacts(tx, owner.teamId, owner.userId);
  if (facts.required.length === 0 && facts.requiredOmissions.length === 0) return {};
  const resolved = resolveSkills({
    agent: {
      modelAlias: null,
      approvalMode: null,
      skills: [],
      exclusiveSkills: true,
      connectors: [],
    },
    team: {
      models: [],
      connectors: [],
      personalSkillsDisabled: false,
      requiredSkills: facts.required,
      requiredOmissions: facts.requiredOmissions,
    },
    user: { skills: [], connectedConnectors: [] },
    approvalFloor: "auto",
    blockedHashes: facts.blockedHashes,
  });
  const { refs, unavailable } = await bundleRefsWithGaps(tx, owner, resolved.skills);
  const omissions = [...resolved.omissions, ...unavailableOmissions(unavailable)];
  const skillRefs = runSkillRefs(refs, resolved.skills);
  return {
    ...(omissions.length > 0 ? { omissions } : {}),
    ...(refs.length > 0
      ? { config: { skills: refs.map((s) => s.name), skill_bundles: refs }, skillRefs }
      : {}),
  };
}

/**
 * A test thread (KOBE-85: agent set, version null; the database allows that only for `is_test`)
 * runs the agent's draft; every other thread its exact pinned version.
 */
function resolveRunAgent(
  tx: KaijuTx,
  owner: { teamId: string; userId: string },
  {
    agentScope,
    agentId,
    agentVersion,
  }: { agentScope: AgentScope; agentId: string; agentVersion: number | null },
) {
  return agentVersion === null
    ? resolveDraftAgent(tx, owner, { agentScope, agentId })
    : resolvePinnedAgent(tx, owner, { agentScope, agentId, agentVersion });
}

/**
 * Run-start agent resolution (KOBE-46 seam, D19), inside the run-start transaction under the
 * thread lock: the thread's exact pinned version for its owner — never a fallback to another
 * version or the default agent (an error fails the run, `agent_unavailable`). The pinned version
 * is resolved against the team by `resolveEffective` (KOBE-75/76): the pinned model (not enabled
 * for the team: error `agent_model_not_enabled`, no fallback), the run's mode (the version's frozen
 * mode under today's site floor, only stricter), and the connectors; `omissions` lists what the
 * resolver left out. The site default agent (no pin) still gets the KOBE-46 site floor.
 * Per call, the policy engine applies the version's frozen `tools.allow`/`tools.deny`
 * (`loadRunAgentTools`, KOBE-481/776).
 */
export const PINNED_AGENTS: RunAgentResolver = {
  /**
   * The model alias the thread's pinned version pins (KOBE-44), the alias `resolve` hands the run:
   * the thread read reports it as `agent_model`, and the chat locks its picker and hides
   * "Regenerate with…" (U22). Reads Postgres only; an unavailable version pins nothing here (its
   * run fails `agent_unavailable` anyway).
   */
  async pinnedModel(tx, input) {
    if (input.agentId === null || input.agentScope === null) return undefined;
    const { agentScope, agentId, agentVersion } = input;
    const pinned = await resolveRunAgent(
      tx,
      { teamId: input.teamId, userId: input.ownerUserId },
      { agentScope, agentId, agentVersion },
    );
    return pinned.ok ? pinned.version.definition.frontmatter.model : undefined;
  },
  async resolve(tx, input) {
    const floor = input.approvalFloor ?? (await readApprovalFloor(tx));
    if (input.agentId === null || input.agentScope === null) {
      const required = await requiredOnly(tx, input);
      // KOBE-620 (KA7): a run without an agent still gets the Kaiju docs tools.
      const kaiju = await kaijuRunServer(tx, {
        teamId: input.teamId,
        userId: input.ownerUserId,
        answerable: false,
        frontmatter: undefined,
        off: await connectorsOffIn(tx, input.teamId, input.threadId),
      });
      // KOBE-762: the built-in git connector, apart from the Kaiju connector.
      const git = await gitRunServer(tx, {
        teamId: input.teamId,
        userId: input.ownerUserId,
        agentId: null,
        eligible: gitEligible(input),
        frontmatter: undefined,
      });
      const builtins = [kaiju, git].filter((s) => s !== undefined);
      const config =
        builtins.length === 0
          ? required.config
          : {
              ...required.config,
              mcp_servers: builtins.map((s) => ({ name: s.name, connector_id: s.connector_id })),
            };
      return {
        ok: true,
        agent: null,
        approvalMode: strictestApprovalMode(input.approvalMode, floor),
        ...required,
        ...(config === undefined ? {} : { config }),
        ...(kaiju === undefined ? {} : { mcp: { servers: [kaiju] } }),
      };
    }
    const owner = { teamId: input.teamId, userId: input.ownerUserId };
    const { agentScope, agentId, agentVersion } = input;
    const pinned = await resolveRunAgent(tx, owner, { agentScope, agentId, agentVersion });
    if (!pinned.ok) {
      return {
        ok: false,
        error: { code: pinned.error, message: "The thread's agent version is not available." },
      };
    }
    const { frontmatter } = pinned.version.definition;
    const team = await loadTeamFacts(tx, input.teamId);
    // A Workbench test chat (KOBE-323) runs its draft alone: no other skill's facts are read.
    const skills = input.onlySkill
      ? onlySkillFacts(input.onlySkill.ref)
      : input.noSkills
        ? NO_SKILL_FACTS
        : await loadSkillFacts(tx, {
            teamId: input.teamId,
            userId: input.ownerUserId,
            agentSkillNames: agentSkills(frontmatter).names,
            personalSkillsDisabled: team.personalSkillsDisabled,
            ...(team.membersMayAddCatalog === undefined
              ? {}
              : { membersMayAddCatalog: team.membersMayAddCatalog }),
            // A published team version runs the local skill versions it froze (KOBE-318).
            ...(pinned.version.skillManifest
              ? { frozen: pinned.version.skillManifest.skills }
              : {}),
          });
    const connectorRows = await loadTeamConnectorRows(tx, input.teamId);
    // A skill eval reads neither the owner's grants nor a site key (KOBE-325/326).
    const connectedConnectors = input.noPersonalGrants
      ? connectedConnectorNames(connectorRows, [], new Date())
      : connectedConnectorNames(
          connectorRows,
          await loadUserGrantFacts(
            tx,
            input.teamId,
            input.ownerUserId,
            input.siteCredentialFacts ?? [],
          ),
          new Date(),
          await loadUsableSiteKeys(tx, connectorRows),
        );
    // KOBE-451: the connectors the owner turned off for this thread are not connected for it.
    const off = await connectorsOffIn(tx, input.teamId, input.threadId);
    const offNames = new Set(connectorRows.filter((r) => off.has(r.id)).map((r) => r.name));
    const usableNames = new Set(connectedConnectors.filter((name) => !offNames.has(name)));
    // MS-8 (KOBE-1019): a connector skill loads only where its member can use the connector.
    const gated = await gateConnectorSkills(
      tx,
      skills,
      new Set(connectorRows.filter((r) => usableNames.has(r.name)).map((r) => r.id)),
    );
    const resolved = resolveEffective(
      buildResolveInput({
        connectedConnectors: [...usableNames],
        frontmatter,
        versionMode: pinned.version.toolManifest.approval_mode.effective,
        floor,
        team,
        skills: gated.facts,
      }),
    );
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const { value } = resolved;
    // Per-session MCP config (KOBE-111): the effective connectors with the tools the agent may see.
    // KOBE-1121: connectors whose resources are on are marked so Pi offers its resource tools.
    const teamMcp = buildRunMcp(
      connectorRows,
      value.connectors,
      frontmatter.tools,
      await loadRunResourceFacts(tx, input.teamId),
    );
    // KOBE-619/620: the built-in Kaiju connector: docs tools on every run (KA7), admin tools for a
    // run its person can answer when the agent names the connector. Its row and its name (for
    // the omissions below) in one read (KOBE-1154).
    const builtin = await loadKaijuBuiltinAndName(tx);
    const kaiju = await kaijuRunServer(tx, {
      builtin: { row: builtin.live },
      teamId: input.teamId,
      userId: input.ownerUserId,
      answerable:
        input.trigger === "user" &&
        input.skillEval === undefined &&
        input.skillTest === undefined &&
        input.onlySkill === undefined &&
        input.noPersonalGrants === undefined,
      frontmatter,
      off,
    });
    // KOBE-762: the built-in git connector, on its own: the Kaiju switches never reach it.
    const git = await gitRunServer(tx, {
      teamId: input.teamId,
      userId: input.ownerUserId,
      agentId,
      eligible: gitEligible(input),
      frontmatter,
    });
    const mcp = {
      ...teamMcp,
      servers: [...teamMcp.servers, ...[kaiju, git].filter((s) => s !== undefined)],
    };
    const mcpServers = mcp.servers.map((s) => ({ name: s.name, connector_id: s.connector_id }));
    // Both this and `resolveRunModel` (lifecycle.ts) exist because the resolver sees aliases only:
    // `resolveRunModel` adds the gateway id/API style and the thread's choice (no resolver input).
    // Only an agent's own pin is its model; otherwise the thread's choice or the team default
    // is picked by the run start (`requestedModel`).
    const model = frontmatter.model !== undefined && value.model !== undefined;
    // Materialization list (KOBE-82), in this same transaction: the blocklist is read once more, so
    // a hash listed since the facts were loaded never reaches a sandbox. These refs are the only
    // skills the sandbox makes present; `skills` (names) always equals their names.
    // A test chat's draft bundle has no version row: its ref comes from `withDraftTests`, which
    // checked the blocklist and the scanned object in this same transaction.
    const { refs: skillBundles, unavailable } = input.onlySkill
      ? { refs: [input.onlySkill.bundle], unavailable: [] }
      : input.noSkills
        ? { refs: [], unavailable: [] }
        : await bundleRefsWithGaps(
            tx,
            { teamId: input.teamId, userId: input.ownerUserId },
            value.skills,
          );
    // A connector the owner turned off here is no "connect it" notice (review LOW-4): left out.
    // The built-in Kaiju connector is never a "connect it" notice (KOBE-619): it has no team row.
    const builtinName = builtin.name;
    const omissions = [
      ...value.omissions.filter(
        (o) => !(o.kind === "connector" && (offNames.has(o.name) || o.name === builtinName)),
      ),
      ...unavailableOmissions(unavailable),
    ];
    // KOBE-776: Pi is not offered the built-ins the agent's allow list leaves out (when it names
    // a built-in at all): the server would refuse them (policy/agent-allow.ts).
    const hidden = hiddenBuiltins(frontmatter.tools?.allow);
    // KOBE-1076: Pi loads codemode only for an agent that has it on and whose tool lists keep it.
    // The policy check denies it to every other run on its own (`loadRunAgentTools`).
    const codemode = agentCodemode(frontmatter) && offersBuiltin(CODEMODE_TOOL, frontmatter.tools);
    const config = {
      ...(codemode ? { codemode: true as const } : {}),
      ...(hidden.length > 0 ? { hidden_tools: hidden } : {}),
      ...(pinned.version.definition.prompt.trim() === ""
        ? {}
        : { system_prompt: pinned.version.definition.prompt }),
      ...(model ? { model: { alias: value.model as string } } : {}),
      ...(mcpServers.length > 0 ? { mcp_servers: mcpServers } : {}),
      ...(skillBundles.length > 0
        ? { skills: skillBundles.map((s) => s.name), skill_bundles: skillBundles }
        : {}),
    };
    // KOBE-297: what this run.start lists, kept with the run so a SKILL.md read can be matched.
    const skillRefs = runSkillRefs(skillBundles, value.skills);
    return {
      ok: true,
      agent: {
        agentId: pinned.agent.id,
        version: pinned.version.version,
        ...(pinned.version.version === null && pinned.version.draftRevision !== null
          ? { draftRevision: pinned.version.draftRevision }
          : {}),
      },
      approvalMode: strictestApprovalMode(input.approvalMode, value.approvalMode),
      omissions,
      mcp,
      ...(skillRefs.length > 0 ? { skillRefs } : {}),
      ...(gated.leftOut.length > 0 ? { connectorSkillsLeftOut: gated.leftOut } : {}),
      ...(Object.keys(config).length > 0 ? { config } : {}),
    };
  },
};
