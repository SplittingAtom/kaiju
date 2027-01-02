import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { KaijuTx } from "../../client.js";
import {
  agentQuestions,
  answerFeedback,
  answerFeedbackHistory,
  connectors,
  contextStarterCache,
  contextStarterMemberPrefs,
  events,
  projects,
  runEvents,
  runs,
  smartStarterOptOuts,
  smartStarterResources,
  smartStarters,
  teamMembers,
  threadAppResults,
  threadBranchLabels,
  threadEntries,
  threadFileLinks,
  threadFolders,
  threads,
  threadVisits,
  users,
} from "../../schema/index.js";
import type { conversations } from "../../tenancy/conversations.js";
import type { ProbeFixture } from "./types.js";

async function insertThread(
  tx: KaijuTx,
  teamId: string,
  values: Partial<typeof threads.$inferInsert> = {},
): Promise<string> {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [row] = await tx
    .insert(threads)
    .values({ teamId, ownerUserId: userId, title: "Probe", ...values })
    .returning({ id: threads.id });
  if (!row) throw new Error("probe: thread insert returned nothing");
  return row.id;
}

/** A top-level folder with a subfolder (KOBE-534); returns the subfolder's id. */
async function insertFolder(tx: KaijuTx, teamId: string): Promise<string> {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [top] = await tx
    .insert(threadFolders)
    .values({ teamId, name: `Probe ${userId.slice(0, 8)}`, createdBy: userId })
    .returning({ id: threadFolders.id });
  if (!top) throw new Error("probe: folder insert returned nothing");
  const [sub] = await tx
    .insert(threadFolders)
    .values({ teamId, parentId: top.id, name: "Probe sub", position: 1, createdBy: userId })
    .returning({ id: threadFolders.id });
  if (!sub) throw new Error("probe: subfolder insert returned nothing");
  return sub.id;
}

async function insertRun(tx: KaijuTx, teamId: string, threadId?: string): Promise<string> {
  const thread = threadId ?? (await insertThread(tx, teamId));
  const [row] = await tx
    .insert(runs)
    .values({ teamId, threadId: thread, trigger: "user", status: "running", startedAt: new Date() })
    .returning({ id: runs.id });
  if (!row) throw new Error("probe: run insert returned nothing");
  return row.id;
}

export const conversationsFixtures: Record<(typeof conversations.team)[number], ProbeFixture> = {
  threads: async (tx, teamId) => {
    // A pinned, archived, renamed fork of another thread (KOBE-215): the fork key is per team.
    const source = await insertThread(tx, teamId);
    const now = new Date();
    await insertThread(tx, teamId, {
      forkedFromThreadId: source,
      forkedAtEntryId: "probe",
      pinnedAt: now,
      archivedAt: now,
      titleLocked: true,
    });
    // Shared with the whole team (KOBE-221): still confined to it.
    await insertThread(tx, teamId, { sharedToTeam: true });
    // Filed in a team folder (KOBE-534): the folder key is per team.
    const folderId = await insertFolder(tx, teamId);
    await insertThread(tx, teamId, { folderId, sharedToTeam: true });
  },
  thread_entries: async (tx, teamId) => {
    const threadId = await insertThread(tx, teamId);
    await tx
      .insert(threadEntries)
      .values({ teamId, threadId, entryId: "probe", type: "message", payload: { probe: true } });
  },
  runs: async (tx, teamId) => {
    await insertRun(tx, teamId);
  },
  run_events: async (tx, teamId) => {
    const runId = await insertRun(tx, teamId);
    await tx.insert(runEvents).values({ teamId, runId, type: "run.started" });
  },
  events: async (tx, teamId) => {
    await tx.insert(events).values({ teamId, kind: "probe", ref: { probe: true } });
  },
  answer_feedback: async (tx, teamId) => {
    // A thumbs down with a comment on an entry of a team-shared thread (KOBE-275), by its owner.
    const threadId = await insertThread(tx, teamId, { sharedToTeam: true });
    const [thread] = await tx
      .select({ ownerUserId: threads.ownerUserId })
      .from(threads)
      .where(eq(threads.id, threadId));
    if (!thread) throw new Error("probe: thread vanished");
    const runId = await insertRun(tx, teamId, threadId);
    await tx
      .insert(threadEntries)
      .values({ teamId, threadId, entryId: "answer", type: "message", payload: { probe: true } });
    await tx.insert(answerFeedback).values({
      teamId,
      threadId,
      runId,
      entryId: "answer",
      userId: thread.ownerUserId,
      rating: "down",
      reasons: ["wrong"],
      comment: "probe comment",
    });
  },
  answer_feedback_history: async (tx, teamId) => {
    // A held rating's kept copy (KOBE-275 review B1); written here directly, as the trigger would.
    const threadId = await insertThread(tx, teamId);
    const [thread] = await tx
      .select({ ownerUserId: threads.ownerUserId })
      .from(threads)
      .where(eq(threads.id, threadId));
    if (!thread) throw new Error("probe: thread vanished");
    const runId = await insertRun(tx, teamId, threadId);
    const now = new Date();
    await tx.insert(answerFeedbackHistory).values({
      teamId,
      feedbackId: randomUUID(),
      threadId,
      runId,
      userId: thread.ownerUserId,
      rating: "down",
      reasons: ["other"],
      comment: "probe kept comment",
      ratedAt: now,
      ratedUpdatedAt: now,
      change: "cleared",
    });
  },
  thread_app_results: async (tx, teamId) => {
    const threadId = await insertThread(tx, teamId);
    const runId = await insertRun(tx, teamId, threadId);
    await tx.insert(threadAppResults).values({
      teamId,
      threadId,
      runId,
      piName: "mcp__probe__open",
      inputSha256: "0".repeat(64),
      connectorId: randomUUID(),
      tool: "open",
      templateUri: "ui://probe/app",
      templateSha256: "1".repeat(64),
      appId: "2".repeat(64),
      storage: "inline",
      result: { content: [] },
      bytes: 14,
    });
  },
  thread_folders: async (tx, teamId) => {
    await insertFolder(tx, teamId);
  },
  thread_branch_labels: async (tx, teamId) => {
    // A label on a branch's first entry (KOBE-543, CT9), written by the thread's owner.
    const threadId = await insertThread(tx, teamId);
    const [thread] = await tx
      .select({ ownerUserId: threads.ownerUserId })
      .from(threads)
      .where(eq(threads.id, threadId));
    if (!thread) throw new Error("probe: thread vanished");
    await tx
      .insert(threadEntries)
      .values({ teamId, threadId, entryId: "root", type: "session", payload: { probe: true } });
    await tx.insert(threadEntries).values({
      teamId,
      threadId,
      entryId: "branch",
      parentId: "root",
      type: "message",
      payload: { probe: true },
    });
    await tx.insert(threadBranchLabels).values({
      teamId,
      threadId,
      entryId: "branch",
      label: "probe label",
      createdBy: thread.ownerUserId,
    });
  },
  thread_file_links: async (tx, teamId) => {
    // A file the thread wrote in its owner's workspace and one it read in a project (KOBE-610).
    const threadId = await insertThread(tx, teamId);
    const [thread] = await tx
      .select({ ownerUserId: threads.ownerUserId })
      .from(threads)
      .where(eq(threads.id, threadId));
    if (!thread) throw new Error("probe: thread vanished");
    const [project] = await tx
      .insert(projects)
      .values({
        teamId,
        slug: `probe-${threadId.slice(0, 8)}`,
        name: "Probe",
        createdBy: thread.ownerUserId,
      })
      .returning({ id: projects.id });
    if (!project) throw new Error("probe: project insert returned nothing");
    await tx.insert(threadFileLinks).values([
      {
        teamId,
        threadId,
        ownerUserId: thread.ownerUserId,
        path: "notes/probe.md",
        access: "write",
      },
      { teamId, threadId, projectId: project.id, path: "docs/probe.md", access: "read" },
    ]);
  },
  thread_visits: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(threadVisits).values({
      teamId,
      userId,
      threadId: await insertThread(tx, teamId),
    });
  },
  smart_starters: async (tx, teamId) => {
    // A generated chip and an admin's pinned one (KOBE-893).
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(smartStarters).values([
      {
        teamId,
        origin: "generated",
        label: "Weekly sales summary",
        prompt: "Summarise last week's sales by region",
        memberCount: 3,
        generatedAt: new Date(),
      },
      {
        teamId,
        origin: "admin",
        label: "Open the handbook",
        prompt: "What does the handbook say about expenses?",
        pinned: true,
        createdBy: userId,
      },
    ]);
  },
  smart_starter_resources: async (tx, teamId) => {
    // A popular project, one of its files and a connector tool (KOBE-893).
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const [project] = await tx
      .insert(projects)
      .values({ teamId, slug: `probe-${userId.slice(0, 8)}`, name: "Probe", createdBy: userId })
      .returning({ id: projects.id });
    if (!project) throw new Error("probe: project insert returned nothing");
    const [connector] = await tx
      .insert(connectors)
      .values({ name: `probe-${randomUUID().slice(0, 8)}`, url: "https://mcp.probe.test/mcp" })
      .returning({ id: connectors.id });
    if (!connector) throw new Error("probe: connector insert returned nothing");
    const counts = { useCount: 5, memberCount: 3, lastUsedAt: new Date() };
    await tx.insert(smartStarterResources).values([
      { teamId, kind: "project", projectId: project.id, ...counts },
      { teamId, kind: "project_file", projectId: project.id, path: "docs/plan.md", ...counts },
      { teamId, kind: "connector", connectorId: connector.id, item: "query", ...counts },
    ]);
  },
  smart_starter_opt_outs: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(smartStarterOptOuts).values({ teamId, userId });
  },
  context_starter_cache: async (tx, teamId) => {
    // A member's cached chips for one attachment set (KOBE-1001): text and a hash only.
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(contextStarterCache).values({
      teamId,
      userId,
      cacheKey: "a".repeat(64),
      chips: [{ label: "Chart revenue by month", prompt: "Chart revenue by month." }],
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  },
  context_starter_member_prefs: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(contextStarterMemberPrefs).values({ teamId, userId, hidden: true });
  },
  agent_questions: async (tx, teamId) => {
    // An answered ask_user card (KOBE-1167): the answers are kept as conversation content.
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    const threadId = await insertThread(tx, teamId, { ownerUserId: userId });
    const runId = await insertRun(tx, teamId, threadId);
    await tx.insert(agentQuestions).values({
      teamId,
      runId,
      threadId,
      userId,
      toolCallId: "probe-call",
      request: { questions: [{ id: "region", prompt: "Which region?", kind: "yes_no" }] },
      status: "answered",
      answeredBy: "member",
      decidedBy: userId,
      answers: { region: { value: true } },
      expiresAt: new Date(Date.now() + 1_800_000),
      answeredAt: new Date(),
    });
  },
};
