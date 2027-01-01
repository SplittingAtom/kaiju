import { randomUUID } from "node:crypto";
import {
  agentScenarioResults,
  agentScenarioRuns,
  teamAgentScenarios,
  agentDraftThreadTold,
  memberSkillEnablements,
  teamAgentDraftBlobs,
  teamAgentDraftHeldChanges,
  teamAgentDraftRevisions,
  registrySkills,
  registryVersions,
  skillDraftFileHistory,
  skillDraftFiles,
  skillDraftHistory,
  skillDraftBlobs,
  skillDraftQueuedEdits,
  skillDraftRevisions,
  skillDraftThreadTold,
  skillDrafts,
  skillEvalResults,
  skillEvalRuns,
  skillPromotionRequests,
  teamMembers,
  teamSkillBackups,
  teamSkillBackupVersions,
  teamSkillBlocks,
  teamSkillRequests,
  teamSkillInstalls,
  teamSkillOptouts,
  agentEvalCaseHistory,
  agentEvalCases,
  orbitEvals,
  teamAgents,
  teamEvalSettings,
  teamAgentRoster,
  agentTransfers,
  siteAgents,
  teamAgentSuspensions,
  teamAgentVersions,
  teamAgentVersionChecks,
  teamSkillReviews,
  teamSkillSettings,
  teamSkills,
  teamSkillVersions,
  threads,
  users,
} from "../../schema/index.js";
import type { agents } from "../../tenancy/agents.js";
import type { ProbeFixture } from "./types.js";
import { insertConnection } from "./git.js";

async function probeAgent(tx: Parameters<ProbeFixture>[0], teamId: string) {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [agent] = await tx
    .insert(teamAgents)
    .values({
      teamId,
      ownerUserId: userId,
      slug: `probe-${userId.slice(0, 8)}`,
      frontmatter: { name: "Probe" },
    })
    .returning({ id: teamAgents.id });
  if (!agent) throw new Error("probe agent insert returned no row");
  return { userId, agentId: agent.id };
}

async function probeSkill(tx: Parameters<ProbeFixture>[0], teamId: string) {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [skill] = await tx
    .insert(teamSkills)
    .values({ teamId, ownerUserId: userId, slug: `probe-${userId.slice(0, 8)}`, description: "p" })
    .returning({ id: teamSkills.id });
  if (!skill) throw new Error("probe skill insert returned no row");
  return { userId, skillId: skill.id };
}

async function probeBackup(tx: Parameters<ProbeFixture>[0], teamId: string) {
  const { connectionId, userId } = await insertConnection(tx, teamId);
  // One per team: both tables' fixtures may run in one team.
  await tx
    .insert(teamSkillBackups)
    .values({
      teamId,
      connectionId,
      hostRepoId: "1",
      repository: "probe/skills",
      branch: "main",
      createdBy: userId,
    })
    .onConflictDoNothing();
}

/** A catalog skill with one approved version (site-wide rows, KOBE-311). */
async function probeCatalogSkill(tx: Parameters<ProbeFixture>[0]) {
  const userId = randomUUID();
  const reviewerId = randomUUID();
  await tx.insert(users).values([
    { id: userId, name: "Probe", email: `${userId}@probe.test` },
    { id: reviewerId, name: "Reviewer", email: `${reviewerId}@probe.test` },
  ]);
  const [skill] = await tx
    .insert(registrySkills)
    .values({ name: `probe-${userId.slice(0, 8)}`, summary: "Probe." })
    .returning({ id: registrySkills.id });
  if (!skill) throw new Error("probe catalog skill insert returned no row");
  const [version] = await tx
    .insert(registryVersions)
    .values({
      skillId: skill.id,
      semver: "1.0.0",
      seq: 1,
      runtimeHash: "0".repeat(64),
      packageHash: "0".repeat(64),
      manifest: {},
      provenance: {},
      source: {},
      scan: {},
      verdict: "pass",
      state: "approved",
      submittedBy: userId,
      reviewedBy: reviewerId,
      approvedAt: new Date(),
    })
    .returning({ id: registryVersions.id });
  if (!version) throw new Error("probe catalog version insert returned no row");
  return { userId, skillId: skill.id, versionId: version.id };
}

export const agentsFixtures: Record<(typeof agents.team)[number], ProbeFixture> = {
  team_agents: async (tx, teamId) => {
    await probeAgent(tx, teamId);
  },
  team_agent_versions: async (tx, teamId) => {
    const { userId, agentId } = await probeAgent(tx, teamId);
    await tx.insert(teamAgentVersions).values({
      teamId,
      agentId,
      version: 1,
      frontmatter: { name: "Probe" },
      prompt: "",
      toolManifest: {},
      skillManifest: { skills: [] },
      publishedBy: userId,
      draftRevision: 1,
    });
  },
  team_agent_version_checks: async (tx, teamId) => {
    const { userId, agentId } = await probeAgent(tx, teamId);
    await tx.insert(teamAgentVersions).values({
      teamId,
      agentId,
      version: 1,
      frontmatter: { name: "Probe" },
      prompt: "",
      toolManifest: {},
      skillManifest: { skills: [] },
      publishedBy: userId,
      draftRevision: 1,
    });
    await tx
      .insert(teamAgentVersionChecks)
      .values({ teamId, agentId, version: 1, status: "not_evaluated", createdBy: userId });
  },
  team_agent_suspensions: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamAgentSuspensions).values({
      teamId,
      agentId: randomUUID(),
      agentScope: "personal",
      suspendedBy: userId,
    });
  },
  team_agent_roster: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx
      .insert(teamAgentRoster)
      .values({ teamId, siteAgentId: randomUUID(), assignedBy: userId });
  },
  agent_transfers: async (tx, teamId) => {
    const [from, to] = [randomUUID(), randomUUID()];
    for (const id of [from, to]) {
      await tx.insert(users).values({ id, name: "Probe", email: `${id}@probe.test` });
    }
    const [agent] = await tx
      .insert(siteAgents)
      .values({
        scope: "personal",
        ownerUserId: from,
        slug: `probe-${from.slice(0, 8)}`,
        frontmatter: { name: "Probe" },
        prompt: "Probe.",
      })
      .returning({ id: siteAgents.id });
    if (!agent) throw new Error("probe agent insert returned no row");
    await tx
      .insert(agentTransfers)
      .values({ teamId, siteAgentId: agent.id, fromUserId: from, toUserId: to });
  },
  team_agent_draft_revisions: async (tx, teamId) => {
    // A member's revision and an agent's of a team agent's draft (KOBE-1030).
    const { userId, agentId } = await probeAgent(tx, teamId);
    await probeAgentBlob(tx, teamId, agentId);
    const base = { teamId, agentId, authorUserId: userId, frontmatter: { name: "Probe" } };
    await tx.insert(teamAgentDraftRevisions).values([
      {
        ...base,
        rev: 1,
        authorKind: "member",
        summary: "Created",
        fields: [],
        promptSha256: PROBE_SHA256,
      },
      {
        ...base,
        rev: 2,
        authorKind: "agent",
        runId: randomUUID(),
        summary: "Changed Instructions",
        fields: ["prompt"],
        memory: "notes_only",
        promptSha256: PROBE_SHA256,
      },
    ]);
  },
  team_agent_draft_blobs: async (tx, teamId) => {
    const { agentId } = await probeAgent(tx, teamId);
    await probeAgentBlob(tx, teamId, agentId);
  },
  team_agent_draft_held_changes: async (tx, teamId) => {
    // A member's held prompt edit and an agent's pending widening (KOBE-1030).
    const { userId, agentId } = await probeAgent(tx, teamId);
    await probeAgentBlob(tx, teamId, agentId);
    await tx.insert(teamAgentDraftHeldChanges).values([
      {
        teamId,
        agentId,
        field: "prompt",
        kind: "queued",
        valueSha256: PROBE_SHA256,
        authorUserId: userId,
      },
      {
        teamId,
        agentId,
        field: "connectors",
        kind: "widening",
        value: ["jira"],
        authorUserId: userId,
        runId: randomUUID(),
        classification: { direction: "widened", added: ["jira"], removed: [] },
      },
    ]);
  },
  agent_draft_thread_told: async (tx, teamId) => {
    // The agent in a conversation was told revision 1 of a team agent's draft (KOBE-1030).
    const { userId, agentId } = await probeAgent(tx, teamId);
    const [thread] = await tx
      .insert(threads)
      .values({ teamId, ownerUserId: userId, title: "Probe" })
      .returning({ id: threads.id });
    if (!thread) throw new Error("probe thread insert returned no row");
    await tx
      .insert(agentDraftThreadTold)
      .values({ teamId, agentId, threadId: thread.id, toldRev: 1 });
  },
  team_skills: async (tx, teamId) => {
    await probeSkill(tx, teamId);
  },
  team_skill_versions: async (tx, teamId) => {
    const { userId, skillId } = await probeSkill(tx, teamId);
    await tx.insert(teamSkillVersions).values({
      teamId,
      skillId,
      version: 1,
      semver: "0.1.0",
      seq: 1,
      frontmatter: { name: "probe", description: "p" },
      source: "zip",
      contentHash: "0".repeat(64),
      storageKey: "probe",
      sizeBytes: 1,
      fileCount: 1,
      uncompressedBytes: 1,
      uploadedBy: userId,
    });
  },
  team_skill_backups: async (tx, teamId) => {
    await probeBackup(tx, teamId);
  },
  team_skill_backup_versions: async (tx, teamId) => {
    await probeBackup(tx, teamId);
    const { userId, skillId } = await probeSkill(tx, teamId);
    await tx.insert(teamSkillVersions).values({
      teamId,
      skillId,
      version: 1,
      semver: "0.1.0",
      seq: 1,
      frontmatter: { name: "probe", description: "p" },
      source: "zip",
      contentHash: "0".repeat(64),
      storageKey: "probe",
      sizeBytes: 1,
      fileCount: 1,
      uncompressedBytes: 1,
      uploadedBy: userId,
    });
    await tx.insert(teamSkillBackupVersions).values({
      teamId,
      skillId,
      version: 1,
      status: "pushed",
      commit: "a".repeat(40),
      tag: "probe/v0.1.0",
      pushedAt: new Date(),
    });
  },
  team_skill_reviews: async (tx, teamId) => {
    const { userId, skillId } = await probeSkill(tx, teamId);
    await tx.insert(teamSkillVersions).values({
      teamId,
      skillId,
      version: 1,
      semver: "0.1.0",
      seq: 1,
      frontmatter: { name: "probe", description: "p" },
      source: "zip",
      contentHash: "0".repeat(64),
      storageKey: "probe",
      sizeBytes: 1,
      fileCount: 1,
      uncompressedBytes: 1,
      uploadedBy: userId,
    });
    await tx.insert(teamSkillReviews).values({
      teamId,
      skillId,
      version: 1,
      scope: "team",
      slug: "probe",
      contentHash: "0".repeat(64),
      flagged: false,
      findings: [],
      scripts: [],
      skipped: [],
    });
  },
  team_skill_installs: async (tx, teamId) => {
    const { userId, skillId, versionId } = await probeCatalogSkill(tx);
    await tx.insert(teamSkillInstalls).values({
      teamId,
      skillId,
      versionId,
      pinMode: "within_major",
      access: "default_on",
      installedBy: userId,
    });
  },
  team_skill_optouts: async (tx, teamId) => {
    const { userId, skillId } = await probeCatalogSkill(tx);
    await tx.insert(teamSkillOptouts).values({ teamId, skillId, optedOutBy: userId });
  },
  team_skill_blocks: async (tx, teamId) => {
    const { userId, skillId } = await probeCatalogSkill(tx);
    await tx.insert(teamSkillBlocks).values({ teamId, skillId, blockedBy: userId });
  },
  team_skill_requests: async (tx, teamId) => {
    // A member's Request for team (KOBE-338).
    const { userId, skillId } = await probeCatalogSkill(tx);
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(teamSkillRequests).values({ teamId, skillId, userId });
  },
  member_skill_enablements: async (tx, teamId) => {
    const { userId, skillId, versionId } = await probeCatalogSkill(tx);
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(memberSkillEnablements).values({
      teamId,
      userId,
      catalogSkillId: skillId,
      enabled: true,
      versionId,
      pinMode: "pinned",
    });
  },
  team_skill_settings: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamSkillSettings).values({ teamId, updatedBy: userId });
  },
  team_eval_settings: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamEvalSettings).values({ teamId, updatedBy: userId });
  },
  orbit_evals: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(orbitEvals).values({
      teamId,
      agentId: randomUUID(),
      agentScope: "team",
      agentSlug: "probe",
      requestedBy: userId,
      draftRevision: 1,
      definition: { frontmatter: { name: "Probe" }, prompt: "" },
      model: "probe/model",
      threshold: 0.2,
      // An eval with a frozen shared case (KOBE-276).
      caseIds: [randomUUID()],
    });
  },
  agent_eval_cases: async (tx, teamId) => {
    // An accepted shared case of a team agent (KOBE-276), by its sharer.
    const { userId, agentId } = await probeAgent(tx, teamId);
    await tx.insert(agentEvalCases).values({
      teamId,
      userId,
      agentScope: "team",
      agentId,
      agentVersion: 1,
      content: { prompt: "probe prompt", answer: "probe answer" },
      status: "accepted",
      expectedBehaviour: "probe expected",
      reviewedAt: new Date(),
    });
  },
  agent_eval_case_history: async (tx, teamId) => {
    // A withdrawn case kept for a hold (KOBE-276); written here directly, as the trigger would.
    const { userId, agentId } = await probeAgent(tx, teamId);
    await tx.insert(agentEvalCaseHistory).values({
      teamId,
      caseId: randomUUID(),
      userId,
      agentScope: "team",
      agentId,
      content: { prompt: "probe kept prompt" },
      status: "open",
      sharedAt: new Date(),
    });
  },
  skill_drafts: async (tx, teamId) => {
    await probeDraft(tx, teamId);
  },
  skill_draft_files: async (tx, teamId) => {
    // One text file and one binary file of a draft (KOBE-320).
    const { userId, draftId } = await probeDraft(tx, teamId);
    await tx.insert(skillDraftFiles).values([
      { teamId, draftId, path: "SKILL.md", textContent: "probe", size: 5, updatedBy: userId },
      {
        teamId,
        draftId,
        path: "assets/x.bin",
        bytes: Buffer.from([0, 1, 2]),
        size: 3,
        updatedBy: userId,
      },
    ]);
  },
  skill_draft_revisions: async (tx, teamId) => {
    // A member's revision and an agent's (KOBE-961).
    const { userId, draftId } = await probeDraft(tx, teamId);
    const files = [{ path: "SKILL.md", sha256: PROBE_SHA256 }];
    await tx.insert(skillDraftRevisions).values([
      {
        teamId,
        draftId,
        rev: 1,
        authorKind: "member",
        authorUserId: userId,
        summary: "Created",
        files,
      },
      {
        teamId,
        draftId,
        rev: 2,
        authorKind: "agent",
        authorUserId: userId,
        runId: randomUUID(),
        summary: "Edited SKILL.md",
        files,
      },
    ]);
  },
  skill_draft_blobs: async (tx, teamId) => {
    const { draftId } = await probeDraft(tx, teamId);
    await probeDraftBlob(tx, teamId, draftId);
  },
  skill_draft_queued_edits: async (tx, teamId) => {
    // A queued write and a queued delete (KOBE-961).
    const { userId, draftId } = await probeDraft(tx, teamId);
    await probeDraftBlob(tx, teamId, draftId);
    await tx.insert(skillDraftQueuedEdits).values([
      { teamId, draftId, path: "SKILL.md", sha256: PROBE_SHA256, authorUserId: userId },
      { teamId, draftId, path: "references/old.md", sha256: null, authorUserId: userId },
    ]);
  },
  skill_draft_thread_told: async (tx, teamId) => {
    // The agent in a conversation of the draft's author was told revision 1 (KOBE-963).
    const { userId, draftId } = await probeDraft(tx, teamId);
    const [thread] = await tx
      .insert(threads)
      .values({ teamId, ownerUserId: userId, title: "Probe" })
      .returning({ id: threads.id });
    if (!thread) throw new Error("probe thread insert returned no row");
    await tx
      .insert(skillDraftThreadTold)
      .values({ teamId, draftId, threadId: thread.id, toldRev: 1 });
  },
  skill_draft_history: async (tx, teamId) => {
    // A deleted draft kept for a hold; written here directly, as the trigger would.
    const userId = await probeUser(tx);
    await tx.insert(skillDraftHistory).values({
      teamId,
      draftId: randomUUID(),
      ownerUserId: userId,
      updatedBy: userId,
      name: "probe",
      shared: false,
      startedFrom: "blank",
      rev: 1,
      change: "deleted",
      draftCreatedAt: new Date(),
      draftUpdatedAt: new Date(),
    });
  },
  skill_draft_file_history: async (tx, teamId) => {
    const userId = await probeUser(tx);
    await tx.insert(skillDraftFileHistory).values({
      teamId,
      draftId: randomUUID(),
      ownerUserId: userId,
      writtenBy: userId,
      path: "SKILL.md",
      textContent: "probe kept",
      size: 10,
      change: "overwritten",
      writtenAt: new Date(),
    });
  },
  skill_promotion_requests: async (tx, teamId) => {
    // A Builder's pending Promote to Site (KOBE-333).
    const { userId, skillId } = await probeSkill(tx, teamId);
    await tx.insert(skillPromotionRequests).values({
      teamId,
      skillId,
      version: 1,
      semver: "0.1.0",
      packageHash: "0".repeat(64),
      requestedBy: userId,
    });
  },
  skill_eval_runs: async (tx, teamId) => {
    await probeEvalRun(tx, teamId);
  },
  skill_eval_results: async (tx, teamId) => {
    // A done execution and a queued one (KOBE-325).
    const evalRunId = await probeEvalRun(tx, teamId);
    const now = new Date();
    await tx.insert(skillEvalResults).values([
      {
        teamId,
        evalRunId,
        caseId: "probe-case",
        withSkill: true,
        state: "done",
        execution: { caseId: "probe-case", status: "passed" },
        startedAt: now,
        finishedAt: now,
        deadlineAt: now,
      },
      { teamId, evalRunId, caseId: "probe-case", withSkill: false },
    ]);
  },
  team_agent_scenarios: async (tx, teamId) => {
    // A team agent's scenario (KOBE-1032).
    const { userId, agentId } = await probeAgent(tx, teamId);
    await tx.insert(teamAgentScenarios).values({
      teamId,
      agentId,
      title: "Probe",
      prompt: "Say hello.",
      expected: "Greets the member.",
      createdBy: userId,
      updatedBy: userId,
    });
  },
  agent_scenario_runs: async (tx, teamId) => {
    await probeScenarioRun(tx, teamId);
  },
  agent_scenario_results: async (tx, teamId) => {
    // A done execution and a queued one (KOBE-1032).
    const { runId, scenarioId } = await probeScenarioRun(tx, teamId);
    const now = new Date();
    await tx.insert(agentScenarioResults).values([
      {
        teamId,
        scenarioRunId: runId,
        scenarioId,
        side: "draft",
        state: "done",
        tested: 1,
        outcome: "completed",
        reply: "Hello.",
        toolCalls: [],
        verdict: "pass",
        costUsd: "0.001",
        startedAt: now,
        finishedAt: now,
      },
      { teamId, scenarioRunId: runId, scenarioId, side: "version" },
    ]);
  },
};

/** A queued skill eval run of a draft (KOBE-325). */
async function probeEvalRun(tx: Parameters<ProbeFixture>[0], teamId: string): Promise<string> {
  const userId = await probeUser(tx);
  const [run] = await tx
    .insert(skillEvalRuns)
    .values({
      teamId,
      startedBy: userId,
      subjectKind: "draft",
      subjectId: randomUUID(),
      subjectRev: 1,
      skillName: "probe",
      packageHash: "a".repeat(64),
      runtimeHash: "b".repeat(64),
      bundleKey: "skills/evals/probe.zip",
      bundleSize: 10,
      mode: "full",
      suite: { cases: [] },
      limits: {},
      progressTotal: 2,
    })
    .returning({ id: skillEvalRuns.id });
  if (!run) throw new Error("probe eval run insert returned no row");
  return run.id;
}

/** A queued scenario run of a team agent's draft against its v1 (KOBE-1032). */
async function probeScenarioRun(tx: Parameters<ProbeFixture>[0], teamId: string) {
  const userId = await probeUser(tx);
  const scenarioId = randomUUID();
  const [run] = await tx
    .insert(agentScenarioRuns)
    .values({
      teamId,
      agentScope: "team",
      agentId: randomUUID(),
      requestedBy: userId,
      draftRevision: 2,
      compareVersion: 1,
      scenarios: [{ id: scenarioId, title: "Probe", prompt: "Say hello.", expected: null }],
      estimate: { executions: 2, costUsd: null, minutes: 2, basis: "suite_size" },
      models: { draft: "probe", version: "probe" },
      progressTotal: 2,
    })
    .returning({ id: agentScenarioRuns.id });
  if (!run) throw new Error("probe scenario run insert returned no row");
  return { runId: run.id, scenarioId };
}

async function probeUser(tx: Parameters<ProbeFixture>[0]): Promise<string> {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  return userId;
}

/** SHA-256 of "probe". */
const PROBE_SHA256 = "ba9c736f19e7f60b7f6764adb0b7908c0a2b394e09b6c09863528c7f2bc86095";

async function probeDraftBlob(tx: Parameters<ProbeFixture>[0], teamId: string, draftId: string) {
  await tx
    .insert(skillDraftBlobs)
    .values({ teamId, draftId, sha256: PROBE_SHA256, textContent: "probe", size: 5 });
}

/** A Workbench draft (KOBE-320), shared with the team's builders. */
async function probeDraft(tx: Parameters<ProbeFixture>[0], teamId: string) {
  const userId = await probeUser(tx);
  const [draft] = await tx
    .insert(skillDrafts)
    .values({ teamId, ownerUserId: userId, updatedBy: userId, name: "probe", shared: true })
    .returning({ id: skillDrafts.id });
  if (!draft) throw new Error("probe draft insert returned no row");
  return { userId, draftId: draft.id };
}

async function probeAgentBlob(tx: Parameters<ProbeFixture>[0], teamId: string, agentId: string) {
  await tx
    .insert(teamAgentDraftBlobs)
    .values({ teamId, agentId, sha256: PROBE_SHA256, textContent: "probe", size: 5 });
}
