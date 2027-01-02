import { randomUUID } from "node:crypto";
import type { KaijuTx } from "../../client.js";
import {
  artifactVersions,
  artifacts,
  files,
  folderVisits,
  memoryDocVersions,
  memoryDocs,
  projectAttachedFolders,
  projectCheckouts,
  projectCommits,
  projectFiles,
  projectMembers,
  projectTreeEntries,
  projects,
  runs,
  teamMemorySettings,
  teamMembers,
  teamStorageQuotas,
  threadAttachedFolders,
  threads,
  users,
  workspaceRailLayouts,
} from "../../schema/index.js";
import type { workspace } from "../../tenancy/workspace.js";
import type { ProbeFixture } from "./types.js";

/** A thread, its owner and a run, for the artifact rows to hang off. */
async function insertThreadAndRun(tx: KaijuTx, teamId: string) {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [thread] = await tx
    .insert(threads)
    .values({ teamId, ownerUserId: userId, title: "Probe" })
    .returning({ id: threads.id });
  if (!thread) throw new Error("probe: thread insert returned nothing");
  const [run] = await tx
    .insert(runs)
    .values({
      teamId,
      threadId: thread.id,
      trigger: "user",
      status: "running",
      startedAt: new Date(),
    })
    .returning({ id: runs.id });
  if (!run) throw new Error("probe: run insert returned nothing");
  return { userId, threadId: thread.id, runId: run.id };
}

/** A personal memory doc with its first version; versions need a doc, docs need an owner. */
async function insertMemoryDoc(tx: KaijuTx, teamId: string) {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [doc] = await tx
    .insert(memoryDocs)
    .values({ teamId, scope: "user", ownerUserId: userId, path: "MEMORY.md" })
    .returning({ id: memoryDocs.id });
  if (!doc) throw new Error("probe: memory doc insert returned nothing");
  await tx.insert(memoryDocVersions).values({
    teamId,
    docId: doc.id,
    version: 1,
    blobRef: `teams/${teamId}/memory/${doc.id}/1`,
    sizeBytes: 5,
    sha256: "0".repeat(64),
    actorKind: "user",
    actorUserId: userId,
  });
  return { docId: doc.id, userId };
}

/** A project with its creator, for members and files to hang off. */
async function insertProject(tx: KaijuTx, teamId: string) {
  const userId = randomUUID();
  await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
  const [project] = await tx
    .insert(projects)
    .values({ teamId, slug: `probe-${userId.slice(0, 8)}`, name: "Probe", createdBy: userId })
    .returning({ id: projects.id });
  if (!project) throw new Error("probe: project insert returned nothing");
  return { projectId: project.id, userId };
}

/** A shared folder, to attach (KOBE-1208). */
async function insertSharedFolder(tx: KaijuTx, teamId: string, createdBy: string) {
  const [folder] = await tx
    .insert(projects)
    .values({
      teamId,
      slug: `folder-${createdBy.slice(0, 8)}`,
      name: "Probe folder",
      kind: "folder",
      saveMode: "direct",
      editAccess: "contributors",
      attachToNew: true,
      createdBy,
    })
    .returning({ id: projects.id });
  if (!folder) throw new Error("probe: folder insert returned nothing");
  return folder.id;
}

/** A project with commit 1, for tree entries and checkouts to hang off. */
async function insertCommit(tx: KaijuTx, teamId: string) {
  const { projectId, userId } = await insertProject(tx, teamId);
  const [commit] = await tx
    .insert(projectCommits)
    .values({
      teamId,
      projectId,
      seq: 1,
      authorUserId: userId,
      authorKind: "user",
      message: "Probe",
      fileCount: 1,
      bytes: 5,
    })
    .returning({ id: projectCommits.id });
  if (!commit) throw new Error("probe: commit insert returned nothing");
  return { projectId, userId, commitId: commit.id };
}

async function insertArtifact(tx: KaijuTx, teamId: string) {
  const { userId, threadId, runId } = await insertThreadAndRun(tx, teamId);
  const [row] = await tx
    .insert(artifacts)
    .values({ teamId, threadId, createdBy: userId, kind: "markdown", title: "Probe" })
    .returning({ id: artifacts.id });
  if (!row) throw new Error("probe: artifact insert returned nothing");
  return { artifactId: row.id, threadId, runId };
}

export const workspaceFixtures: Record<(typeof workspace.team)[number], ProbeFixture> = {
  artifacts: async (tx, teamId) => {
    await insertArtifact(tx, teamId);
  },
  artifact_versions: async (tx, teamId) => {
    const { artifactId, threadId, runId } = await insertArtifact(tx, teamId);
    await tx.insert(artifactVersions).values({
      teamId,
      artifactId,
      version: 1,
      threadId,
      blobRef: `teams/${teamId}/threads/${threadId}/artifacts/${artifactId}/v1`,
      sizeBytes: 5,
      sha256: "0".repeat(64),
      runId,
      toolCallId: "probe",
    });
  },
  files: async (tx, teamId) => {
    const { userId, threadId } = await insertThreadAndRun(tx, teamId);
    await tx.insert(files).values({
      teamId,
      userId,
      threadId,
      kind: "upload",
      name: "probe.txt",
      sizeBytes: 5,
      sha256: "0".repeat(64),
      mimeType: "text/plain",
      blobRef: `teams/${teamId}/threads/${threadId}/files/probe`,
    });
  },
  team_storage_quotas: async (tx, teamId) => {
    const { userId } = await insertThreadAndRun(tx, teamId);
    await tx.insert(teamStorageQuotas).values({ teamId, maxBytes: 1024, updatedBy: userId });
  },
  memory_docs: async (tx, teamId) => {
    await insertMemoryDoc(tx, teamId);
  },
  memory_doc_versions: async (tx, teamId) => {
    const { docId } = await insertMemoryDoc(tx, teamId);
    await tx.insert(memoryDocVersions).values({
      teamId,
      docId,
      version: 2,
      blobRef: `teams/${teamId}/memory/${docId}/2`,
      sizeBytes: 5,
      sha256: "0".repeat(64),
      actorKind: "agent",
    });
  },
  team_memory_settings: async (tx, teamId) => {
    const { userId } = await insertThreadAndRun(tx, teamId);
    await tx.insert(teamMemorySettings).values({ teamId, updatedBy: userId });
  },
  projects: async (tx, teamId) => {
    const { userId } = await insertProject(tx, teamId);
    // KOBE-1201: a shared folder is a project row too.
    await insertSharedFolder(tx, teamId, userId);
  },
  project_members: async (tx, teamId) => {
    const { projectId, userId } = await insertProject(tx, teamId);
    await tx
      .insert(projectMembers)
      .values({ teamId, projectId, userId, role: "owner", addedBy: userId });
  },
  project_files: async (tx, teamId) => {
    const { projectId, userId } = await insertProject(tx, teamId);
    await tx.insert(projectFiles).values({
      teamId,
      projectId,
      path: "docs/probe.txt",
      sizeBytes: 5,
      sha256: "0".repeat(64),
      mimeType: "text/plain",
      blobRef: `teams/${teamId}/projects/${projectId}/files/probe`,
      addedBy: userId,
    });
  },
  project_commits: async (tx, teamId) => {
    await insertCommit(tx, teamId);
  },
  project_tree_entries: async (tx, teamId) => {
    const { projectId } = await insertCommit(tx, teamId);
    await tx.insert(projectTreeEntries).values({
      teamId,
      projectId,
      fromSeq: 1,
      path: "docs/probe.txt",
      sha256: "0".repeat(64),
      blobRef: `teams/${teamId}/projects/${projectId}/blobs/${"0".repeat(64)}`,
      sizeBytes: 5,
      mimeType: "text/plain",
    });
  },
  project_checkouts: async (tx, teamId) => {
    const { projectId, userId, commitId } = await insertCommit(tx, teamId);
    await tx.insert(projectCheckouts).values({ teamId, projectId, userId, baseCommitId: commitId });
  },
  project_attached_folders: async (tx, teamId) => {
    const { projectId, userId } = await insertProject(tx, teamId);
    const folderId = await insertSharedFolder(tx, teamId, userId);
    await tx
      .insert(projectAttachedFolders)
      .values({ teamId, projectId, folderId, attachedBy: userId });
  },
  thread_attached_folders: async (tx, teamId) => {
    const { userId, threadId } = await insertThreadAndRun(tx, teamId);
    const folderId = await insertSharedFolder(tx, teamId, userId);
    await tx
      .insert(threadAttachedFolders)
      .values({ teamId, threadId, folderId, attachedBy: userId });
  },
  folder_visits: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    const folderId = await insertSharedFolder(tx, teamId, userId);
    await tx.insert(folderVisits).values({ teamId, userId, folderId, seenSeq: 0, openedSeq: 1 });
  },
  workspace_rail_layouts: async (tx, teamId) => {
    const userId = randomUUID();
    await tx.insert(users).values({ id: userId, name: "Probe", email: `${userId}@probe.test` });
    await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
    await tx.insert(workspaceRailLayouts).values({
      teamId,
      userId,
      layout: { open: ["projects", "my-files"], sizes: {} },
    });
  },
};
