import { endUnreachableThreadRules } from "../policy/user-rules.js";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isLegalHoldViolation,
  isNotNull,
  isNull,
  isUnderLegalHold,
  lockLegalHolds,
  memoryDocs,
  ne,
  sql,
  projectFiles,
  projectMembers,
  projects,
  teamMembers,
  threads,
  users,
  type KaijuTx,
  type TeamRole,
} from "@kaiju/db";
import type {
  CreateProjectRequest,
  Project,
  ProjectMember,
  ProjectMemberRole,
  ProjectRole,
  TransferOwnerResponse,
  UpdateProjectRequest,
} from "@kaiju/protocol";
import { canPinAgent, findPinnableAgent } from "../agents/versions.js";
import { confirmsUse, folderUsedIn } from "./attached-folders.js";
import { projectCheckouts } from "./checkouts.js";
import { queueProjectBlobs } from "./tree.js";
import { recordAudit } from "../audit/record.js";
import { decide, type ProjectAccess, type ProjectRow } from "./access.js";
import { deriveSlug, slugCandidates } from "./slug.js";
import { membersOf, type ProjectMounts } from "./mounts.js";
import { NEW_PROJECT_SAVE_MODE, saveModeOf } from "./save-mode.js";
import {
  switchSaveMode,
  uncommittedMessage,
  unsyncedMessage,
  type UncommittedPerson,
} from "./switch-save-mode.js";
import { projectWriteBlock } from "./repo-state.js";

export type ProjectFailure =
  | "slug_taken"
  | "not_in_team"
  | "invalid_agent"
  | "last_owner"
  | "already_exists"
  | "not_found"
  | "forbidden"
  | "archived"
  | "in_use"
  | "uncommitted_work"
  /** KOBE-1201 (SV5): a sandbox may hold edits the server has not got. */
  | "unsynced_work"
  | "legal_hold"
  | "user_deactivated"
  /** KOBE-765 review L3: a conversion to a Repo is running or failed; abandon it first. */
  | "conversion_in_progress"
  /** KOBE-1201 (SF2): instructions or a default agent for a shared folder. */
  | "not_for_folders"
  /** KOBE-1201 (SF3): `edit_access` for a project or Repo. */
  | "folders_only"
  /** KOBE-1201 (SV5): a folder always saves directly, a Repo always with review. */
  | "save_mode_fixed"
  /** KOBE-1210 (SF7, SF8): a folder is used elsewhere than the member confirmed. */
  | "folder_use_changed"
  /** KOBE-1210: a folder isn't deleted under a hold, also one that never had a file. */
  | "folder_held";

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error: ProjectFailure;
      readonly detail?: string;
      /** `uncommitted_work`, `unsynced_work` of a switch to saving directly: whose changes. */
      readonly people?: readonly UncommittedPerson[];
    };

const fail = (error: ProjectFailure, detail?: string): Outcome<never> => ({
  ok: false,
  error,
  ...(detail === undefined ? {} : { detail }),
});

interface Viewer {
  readonly teamId: string;
  readonly userId: string;
}

export async function toProject(
  tx: KaijuTx,
  teamId: string,
  row: ProjectRow,
  myRole: ProjectRole | undefined,
): Promise<Project> {
  // One query per project: its file count and (KOBE-768) a running or failed conversion, which
  // holds the project's writes (at most one, a partial unique index); the Files panel says so.
  const facts = await tx.execute<{ n: number; held: string | null }>(sql`
    SELECT
      (SELECT count(*)::int FROM project_files
        WHERE team_id = ${teamId} AND project_id = ${row.id}) AS n,
      (SELECT status FROM git_conversions
        WHERE team_id = ${teamId} AND project_id = ${row.id} AND status IN ('running', 'failed')
        LIMIT 1) AS held`);
  const held = facts.rows[0]?.held;
  return {
    id: row.id,
    team_id: row.teamId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    default_agent_id: row.defaultAgentId,
    my_role: myRole ?? null,
    file_count: Number(facts.rows[0]?.n ?? 0),
    head_commit_id: row.headCommitId,
    live_bytes: row.liveBytes,
    history_bytes: row.historyBytes,
    live_objects: row.liveObjects,
    history_objects: row.historyObjects,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    archived_at: row.archivedAt?.toISOString() ?? null,
    kind: row.kind,
    repo_conversion: held === "running" || held === "failed" ? held : null,
    save_mode: saveModeOf(row),
    edit_access: row.editAccess,
    ...(row.kind === "folder" ? { attach_to_new: row.attachToNew } : {}),
  };
}

/** A default agent must be a team or gallery agent that can start threads: personal agents only work for their owner. */
async function validAgent(tx: KaijuTx, viewer: Viewer, agentId: string): Promise<boolean> {
  const agent = await findPinnableAgent(tx, viewer, agentId);
  return agent !== null && agent.scope !== "personal" && canPinAgent(agent);
}

async function usersInTeam(tx: KaijuTx, teamId: string, userIds: readonly string[]) {
  if (userIds.length === 0) return true;
  const rows = await tx
    .select({ id: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), inArray(teamMembers.userId, [...userIds])));
  return rows.length === new Set(userIds).size;
}

async function freeSlug(tx: KaijuTx, teamId: string, base: string): Promise<string | undefined> {
  for (const candidate of slugCandidates(base)) {
    const [taken] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.teamId, teamId), eq(projects.slug, candidate)));
    if (!taken) return candidate;
  }
  return undefined;
}

/** SF2: a shared folder has neither instructions nor a default agent. */
const hasProjectOnlyFields = (
  body: Pick<UpdateProjectRequest, "instructions" | "default_agent_id">,
): boolean => Boolean(body.instructions) || Boolean(body.default_agent_id);

/** What a shared folder was made from (KOBE-1205), for its audit row. */
export type CreatedFrom =
  { readonly from: "my_files" } | { readonly from: "project"; readonly sourceProjectId: string };

/**
 * Creates a project or (KOBE-1201) a shared folder; the creator becomes `owner`. Audit has ids and
 * field names only.
 */
export async function createProject(
  tx: KaijuTx,
  viewer: Viewer,
  body: CreateProjectRequest,
  /** Promote to project (KOBE-586) picks the id first: its blobs are copied before the insert. */
  options: {
    readonly id?: string;
    /** The caller audits it with {@link auditCreated} once its other writes are done. */
    readonly audit?: false;
  } = {},
): Promise<Outcome<{ row: ProjectRow }>> {
  const folder = body.kind === "folder";
  if (folder && hasProjectOnlyFields(body)) return fail("not_for_folders");
  if (!folder && body.edit_access !== undefined) return fail("folders_only");
  const members = [...new Set(body.member_user_ids ?? [])].filter((id) => id !== viewer.userId);
  if (!(await usersInTeam(tx, viewer.teamId, members))) return fail("not_in_team");
  if (body.default_agent_id && !(await validAgent(tx, viewer, body.default_agent_id))) {
    return fail("invalid_agent");
  }
  const slug =
    body.slug !== undefined
      ? await freeSlug(tx, viewer.teamId, body.slug).then((s) => (s === body.slug ? s : undefined))
      : await freeSlug(tx, viewer.teamId, deriveSlug(body.name));
  if (slug === undefined) return fail("slug_taken");
  const [row] = await tx
    .insert(projects)
    .values({
      ...(options.id === undefined ? {} : { id: options.id }),
      teamId: viewer.teamId,
      slug,
      name: body.name,
      description: body.description ?? "",
      instructions: body.instructions ?? "",
      defaultAgentId: body.default_agent_id ?? null,
      kind: folder ? "folder" : "project",
      saveMode: folder ? "direct" : NEW_PROJECT_SAVE_MODE,
      editAccess: folder ? (body.edit_access ?? "contributors") : "chosen",
      createdBy: viewer.userId,
    })
    .returning();
  if (!row) throw new Error("project insert returned no row");
  await tx.insert(projectMembers).values([
    {
      teamId: viewer.teamId,
      projectId: row.id,
      userId: viewer.userId,
      role: "owner",
      addedBy: viewer.userId,
    },
    ...members.map((userId) => ({
      teamId: viewer.teamId,
      projectId: row.id,
      userId,
      role: "editor" as const,
      addedBy: viewer.userId,
    })),
  ]);
  if (options.audit !== false) await auditCreated(tx, row);
  return { ok: true, value: { row } };
}

export async function auditCreated(
  tx: KaijuTx,
  row: ProjectRow,
  from?: CreatedFrom,
): Promise<void> {
  await recordAudit(tx, {
    action: "project.created",
    teamId: row.teamId,
    target: {
      projectId: row.id,
      ...(row.kind === "folder" ? { kind: "folder", editAccess: row.editAccess } : {}),
      ...from,
    },
  });
}

/** Lists hold projects and Repos, or only shared folders (KOBE-1201); never both unasked. */
const ofKind = (foldersOnly: boolean | undefined) =>
  foldersOnly === true ? eq(projects.kind, "folder") : ne(projects.kind, "folder");

/**
 * Projects the caller may view (PR3, PJ2): readers included, every project for a team admin.
 * `editorOnly` (`?role=editor`) narrows to the projects the caller may edit. Shared folders are
 * left out; `foldersOnly` (`?kind=folder`) lists them instead.
 */
export async function listProjects(
  tx: KaijuTx,
  viewer: Viewer,
  options: {
    includeArchived: boolean;
    teamRole: TeamRole;
    editorOnly?: boolean;
    foldersOnly?: boolean;
  },
): Promise<Project[]> {
  const rows = await tx
    .select({ project: projects, role: projectMembers.role })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.teamId, projects.teamId),
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, viewer.userId),
      ),
    )
    .where(
      and(
        eq(projects.teamId, viewer.teamId),
        ofKind(options.foldersOnly),
        options.includeArchived ? undefined : isNull(projects.archivedAt),
      ),
    )
    .orderBy(asc(projects.name), asc(projects.id));
  const out: Project[] = [];
  for (const { project, role: explicit } of rows) {
    const { role, can } = decide(options.teamRole, explicit ?? undefined, project);
    if (!can.view || (options.editorOnly === true && !can.edit)) continue;
    out.push(await toProject(tx, viewer.teamId, project, role));
  }
  return out;
}

/**
 * Projects without an owner row (PR5: the only owner left the workspace), for team admins to
 * assign one ("No owner: assign one"). Archived ones only with `includeArchived`, shared folders
 * (SF10) with `foldersOnly`.
 */
export async function listOwnerless(
  tx: KaijuTx,
  teamId: string,
  options: { includeArchived: boolean; foldersOnly?: boolean },
): Promise<Project[]> {
  const rows = await tx
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.teamId, teamId),
        ofKind(options.foldersOnly),
        options.includeArchived ? undefined : isNull(projects.archivedAt),
        sql`NOT EXISTS (SELECT 1 FROM project_members m
                         WHERE m.team_id = ${projects.teamId} AND m.project_id = ${projects.id}
                           AND m.role = 'owner')`,
      ),
    )
    .orderBy(asc(projects.name), asc(projects.id));
  const out: Project[] = [];
  for (const row of rows) out.push(await toProject(tx, teamId, row, undefined));
  return out;
}

/** Every check comes before the first write: a refusal leaves the project as it was. */
export async function updateProject(
  tx: KaijuTx,
  mounts: ProjectMounts,
  viewer: Viewer,
  access: ProjectAccess,
  { confirmed_use: confirmedUse, ...body }: UpdateProjectRequest,
  /** Who just confirmed that their sandbox holds no unsynced edit (`confirmCheckouts`). */
  confirmed: ReadonlySet<string> = new Set(),
): Promise<Outcome<{ row: ProjectRow }>> {
  const folder = access.project.kind === "folder";
  if (folder && hasProjectOnlyFields(body)) return fail("not_for_folders");
  if (!folder && body.edit_access !== undefined) return fail("folders_only");
  const was = access.project.archivedAt !== null;
  // SF7 (KOBE-1210): nobody changes an archived folder, whose name and description every agent in
  // the conversations that have it reads. Its people can change, so that someone can own it again.
  const more = Object.keys(body).some((field) => field !== "archived");
  if (folder && was && body.archived !== false && more) return fail("archived");
  if (folder && !was && body.archived === true) {
    const use = await folderUsedIn(tx, access.project);
    if (!confirmsUse(use, confirmedUse)) return fail("folder_use_changed");
  }
  if (body.default_agent_id && !(await validAgent(tx, viewer, body.default_agent_id))) {
    return fail("invalid_agent");
  }
  if (
    body.archived === true &&
    (await projectWriteBlock(tx, viewer.teamId, access.project.id)) === "converting"
  ) {
    return fail("conversion_in_progress");
  }
  if (body.save_mode !== undefined) {
    const switched = await switchSaveMode(tx, mounts, viewer, access, body.save_mode, confirmed);
    if (!switched.ok) {
      if (!("people" in switched)) return fail(switched.error);
      const message = switched.error === "uncommitted_work" ? uncommittedMessage : unsyncedMessage;
      return { ...switched, detail: message(switched.people) };
    }
  }
  const [row] = await tx
    .update(projects)
    .set({
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.instructions === undefined ? {} : { instructions: body.instructions }),
      ...(body.default_agent_id === undefined ? {} : { defaultAgentId: body.default_agent_id }),
      ...(body.edit_access === undefined ? {} : { editAccess: body.edit_access }),
      ...(body.archived === undefined
        ? {}
        : { archivedAt: body.archived ? (access.project.archivedAt ?? new Date()) : null }),
      // SF7 (KOBE-1208): archiving ends the mark; unarchiving does not bring it back.
      ...(body.archived === true ? { attachToNew: false } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(projects.teamId, viewer.teamId), eq(projects.id, access.project.id)))
    .returning();
  if (!row) throw new Error("project update returned no row");
  // Field names only: instructions and descriptions are content, never audited.
  await recordAudit(tx, {
    action: "project.updated",
    teamId: viewer.teamId,
    target: {
      projectId: row.id,
      fields: Object.keys(body).sort(),
      ...(body.archived === undefined || body.archived === was ? {} : { archived: body.archived }),
    },
  });
  if (row.editAccess !== access.project.editAccess) {
    await recordAudit(tx, {
      action: "project.edit_access_changed",
      teamId: viewer.teamId,
      target: { projectId: row.id, from: access.project.editAccess, to: row.editAccess },
    });
  }
  if (access.project.attachToNew && !row.attachToNew) {
    await recordAudit(tx, {
      action: "project.attach_to_new_changed",
      teamId: viewer.teamId,
      target: { projectId: row.id, attachToNew: false, reason: "archived" },
    });
  }
  return { ok: true, value: { row } };
}

/**
 * Hard delete, refused while threads, project memory or files still point at the project. Returns
 * who may still have its files: the caller passes them to {@link ProjectMounts.membersChanged}
 * once this is committed (KOBE-1208), since nothing leads to them any more.
 */
export async function deleteProject(
  tx: KaijuTx,
  viewer: Viewer,
  project: ProjectRow,
  confirmed: {
    /** Working copies with uncommitted changes the caller agreed to discard (KOBE-780). */
    readonly uncommitted?: number | undefined;
    /** A shared folder: where the caller saw it used ({@link confirmsUse}). */
    readonly use?: string | undefined;
  } = {},
): Promise<Outcome<readonly string[]>> {
  const projectId = project.id;
  // A running or failed conversion holds the project (review L3): abandon it first.
  if ((await projectWriteBlock(tx, viewer.teamId, projectId)) === "converting") {
    return fail("conversion_in_progress");
  }
  const [t] = await tx
    .select({ n: count() })
    .from(threads)
    .where(and(eq(threads.teamId, viewer.teamId), eq(threads.projectId, projectId)));
  const [m] = await tx
    .select({ n: count() })
    .from(memoryDocs)
    .where(and(eq(memoryDocs.teamId, viewer.teamId), eq(memoryDocs.projectId, projectId)));
  const [f] = await tx
    .select({ n: count() })
    .from(projectFiles)
    .where(and(eq(projectFiles.teamId, viewer.teamId), eq(projectFiles.projectId, projectId)));
  const blockers = [
    [t?.n ?? 0, "threads"],
    [m?.n ?? 0, "memory documents"],
    [f?.n ?? 0, "files"],
  ] as const;
  const held = blockers.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`);
  if (held.length > 0) return fail("in_use", held.join(", "));
  const use = project.kind === "folder" ? await folderUsedIn(tx, project) : undefined;
  if (use !== undefined) {
    if (!confirmsUse(use, confirmed.use)) return fail("folder_use_changed");
    // The guard below is over versions, which a folder without any does not have.
    await lockLegalHolds(tx);
    if (await isUnderLegalHold(tx, viewer.teamId)) return fail("folder_held");
  }
  // KOBE-780 (P2-42): the checkouts end with the project (cascade); each is audited, with how
  // many held uncommitted changes (the web's confirm names them before the delete).
  // The caller holds the project row lock, so no checkout starts between this count and the delete.
  const copies = await projectCheckouts(tx, viewer.teamId, projectId);
  const uncommitted = copies.filter((c) => c.changed_files > 0).length;
  if (uncommitted > (confirmed.uncommitted ?? 0))
    return fail("uncommitted_work", String(uncommitted));
  const members = await membersOf(tx, viewer.teamId, projectId);
  try {
    // A savepoint: the hold guard over commit history (0200) refuses the cascade with KH001.
    await tx.transaction(async (sp) => {
      // The history's objects go to the blob deleter (KOBE-579), which deletes each once no row
      // of the team names it any more; queued with the delete, so a refusal queues nothing.
      const refs = await sp.execute<{ key: string }>(sql`
        SELECT DISTINCT blob_ref AS key FROM project_tree_entries
         WHERE team_id = ${viewer.teamId} AND project_id = ${projectId}`);
      await queueProjectBlobs(
        sp,
        viewer.teamId,
        projectId,
        viewer.userId,
        refs.rows.map((r) => r.key),
      );
      await sp
        .delete(projects)
        .where(and(eq(projects.teamId, viewer.teamId), eq(projects.id, projectId)));
    });
  } catch (err) {
    if (isLegalHoldViolation(err)) return fail("legal_hold");
    throw err;
  }
  for (const copy of copies) {
    await recordAudit(tx, {
      action: "project.checkout_discarded",
      actor: { kind: "user", id: viewer.userId },
      teamId: viewer.teamId,
      target: { projectId, userId: copy.user_id, reason: "project_deleted" },
    });
  }
  await recordAudit(tx, {
    action: "project.deleted",
    teamId: viewer.teamId,
    target: {
      projectId,
      workingCopies: copies.length,
      uncommittedWorkingCopies: uncommitted,
      ...(use === undefined ? {} : { kind: "folder", attachedProjects: use.projects.length }),
    },
  });
  return { ok: true, value: members };
}

// ----------------------------------------------------------------------------- members

export async function listMembers(tx: KaijuTx, teamId: string, projectId: string) {
  const rows = await tx
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.teamId, teamId), eq(projectMembers.projectId, projectId)))
    .orderBy(asc(projectMembers.addedAt), asc(projectMembers.userId));
  return rows.map((r): ProjectMember => ({
    user_id: r.userId,
    role: r.role,
    added_at: r.addedAt.toISOString(),
  }));
}

async function ownerCount(tx: KaijuTx, teamId: string, projectId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.teamId, teamId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.role, "owner"),
      ),
    );
  return row?.n ?? 0;
}

/** The project's explicit role set after a change (audit GV4: counts, never who). */
async function roleCounts(tx: KaijuTx, teamId: string, projectId: string) {
  const rows = await tx
    .select({ role: projectMembers.role, n: count() })
    .from(projectMembers)
    .where(and(eq(projectMembers.teamId, teamId), eq(projectMembers.projectId, projectId)))
    .groupBy(projectMembers.role);
  const of = (role: ProjectMemberRole) => rows.find((r) => r.role === role)?.n ?? 0;
  return { owner: of("owner"), editor: of("editor") };
}

async function currentRole(tx: KaijuTx, teamId: string, projectId: string, userId: string) {
  const [row] = await tx
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.teamId, teamId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    );
  return row?.role;
}

export async function addMember(
  tx: KaijuTx,
  viewer: Viewer,
  projectId: string,
  member: { userId: string; role: ProjectMemberRole },
): Promise<Outcome<ProjectMember>> {
  if (!(await usersInTeam(tx, viewer.teamId, [member.userId]))) return fail("not_in_team");
  if ((await currentRole(tx, viewer.teamId, projectId, member.userId)) !== undefined) {
    return fail("already_exists");
  }
  const [row] = await tx
    .insert(projectMembers)
    .values({
      teamId: viewer.teamId,
      projectId,
      userId: member.userId,
      role: member.role,
      addedBy: viewer.userId,
    })
    .returning();
  if (!row) throw new Error("project member insert returned no row");
  await recordAudit(tx, {
    action: "project.member_added",
    teamId: viewer.teamId,
    target: { projectId, userId: member.userId, role: member.role },
  });
  return {
    ok: true,
    value: {
      user_id: row.userId,
      role: row.role,
      added_at: row.addedAt.toISOString(),
    },
  };
}

/** Sets a role; a workspace member without a row (an implicit reader, RV1) gets one. */
export async function setMemberRole(
  tx: KaijuTx,
  viewer: Viewer,
  access: ProjectAccess,
  userId: string,
  role: ProjectMemberRole,
): Promise<Outcome<ProjectMember>> {
  const projectId = access.project.id;
  const before = await currentRole(tx, viewer.teamId, projectId, userId);
  if (before === undefined) return addMember(tx, viewer, projectId, { userId, role });
  if (
    before === "owner" &&
    role !== "owner" &&
    (await ownerCount(tx, viewer.teamId, projectId)) <= 1
  ) {
    return fail("last_owner");
  }
  const [row] = await tx
    .update(projectMembers)
    .set({ role })
    .where(
      and(
        eq(projectMembers.teamId, viewer.teamId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .returning();
  if (!row) throw new Error("project member update returned no row");
  await recordAudit(tx, {
    action: "project.member_role_changed",
    teamId: viewer.teamId,
    target: {
      projectId,
      userId,
      from: before,
      to: role,
      roles: await roleCounts(tx, viewer.teamId, projectId),
    },
  });
  return {
    ok: true,
    value: {
      user_id: row.userId,
      role: row.role,
      added_at: row.addedAt.toISOString(),
    },
  };
}

export async function removeMember(
  tx: KaijuTx,
  viewer: Viewer,
  projectId: string,
  userId: string,
): Promise<Outcome<null>> {
  const before = await currentRole(tx, viewer.teamId, projectId, userId);
  if (before === undefined) return fail("not_found");
  if (before === "owner" && (await ownerCount(tx, viewer.teamId, projectId)) <= 1) {
    return fail("last_owner");
  }
  await tx
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.teamId, viewer.teamId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    );
  // The removed member's remembered approvals in this project's threads end for good (S2).
  await endUnreachableThreadRules(tx, viewer.teamId);
  await recordAudit(tx, {
    action: "project.member_removed",
    teamId: viewer.teamId,
    target: { projectId, userId },
  });
  return { ok: true, value: null };
}

/**
 * Hands the project to `toUserId` (PR5, `POST /v1/projects/{id}/owner`; owners and team admins,
 * under the project row lock). The target, who must be in the workspace and active (a deactivated
 * account is refused `user_deactivated`, 422 `invalid_input`), becomes an owner. When
 * the caller is an owner handing over to someone else, the caller becomes an editor
 * (`previous_owner_user_id` = the caller); a team admin who is not an owner assigns an owner and
 * nobody is demoted (`previous_owner_user_id` null). Audited `project.owner_transferred`.
 */
export async function transferOwner(
  tx: KaijuTx,
  viewer: Viewer,
  access: ProjectAccess,
  toUserId: string,
): Promise<Outcome<TransferOwnerResponse>> {
  const projectId = access.project.id;
  if (!(await usersInTeam(tx, viewer.teamId, [toUserId]))) return fail("not_in_team");
  const [inactive] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, toUserId), isNotNull(users.deactivatedAt)));
  if (inactive) return fail("user_deactivated");
  const callerRole = await currentRole(tx, viewer.teamId, projectId, viewer.userId);
  const targetRole = await currentRole(tx, viewer.teamId, projectId, toUserId);
  if (targetRole === undefined) {
    await tx.insert(projectMembers).values({
      teamId: viewer.teamId,
      projectId,
      userId: toUserId,
      role: "owner",
      addedBy: viewer.userId,
    });
  } else if (targetRole !== "owner") {
    await setRole(tx, viewer.teamId, projectId, toUserId, "owner");
  }
  const handover = callerRole === "owner" && toUserId !== viewer.userId;
  if (handover) await setRole(tx, viewer.teamId, projectId, viewer.userId, "editor");
  const fromUserId = handover ? viewer.userId : null;
  await recordAudit(tx, {
    action: "project.owner_transferred",
    teamId: viewer.teamId,
    target: { projectId, toUserId, fromUserId },
  });
  return {
    ok: true,
    value: { project_id: projectId, owner_user_id: toUserId, previous_owner_user_id: fromUserId },
  };
}

async function setRole(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  userId: string,
  role: ProjectMemberRole,
): Promise<void> {
  await tx
    .update(projectMembers)
    .set({ role })
    .where(
      and(
        eq(projectMembers.teamId, teamId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    );
}
