import { and, eq, inArray, projects, sql, users, type KaijuTx } from "@kaiju/db";
import type { ProjectSaveMode } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import { lockWorkspace } from "../workspace-sync/store.js";
import type { ProjectAccess } from "./access.js";
import { discard, projectCheckouts } from "./checkouts.js";
import type { ProjectMounts } from "./mounts.js";
import { projectWriteBlock } from "./repo-state.js";

/** Switching a project between its save modes (KOBE-1201, SV5). */

export interface UncommittedPerson {
  readonly id: string;
  readonly name: string;
}

export type SaveModeSwitch =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: "save_mode_fixed" | "conversion_in_progress" }
  | {
      readonly ok: false;
      readonly error: "uncommitted_work";
      readonly people: readonly UncommittedPerson[];
    };

/**
 * SV5: switches a project's save mode (the caller checked `manage` and holds the project row
 * lock). Going to `direct` is refused while any working copy holds uncommitted changes, naming
 * who has them; working copies without changes end (audited), as on Discard. Each member's
 * workspace lock is taken before their copy is read, so a change synced meanwhile is either seen
 * here or arrives after the copy ended. A refusal has written nothing.
 */
export async function switchSaveMode(
  tx: KaijuTx,
  mounts: ProjectMounts,
  viewer: { readonly teamId: string; readonly userId: string },
  access: ProjectAccess,
  to: ProjectSaveMode,
): Promise<SaveModeSwitch> {
  const { project, saveMode: from } = access;
  if (to === from) return { ok: true };
  if (project.kind !== "project") return { ok: false, error: "save_mode_fixed" };
  const { teamId } = viewer;
  if ((await projectWriteBlock(tx, teamId, project.id)) !== null) {
    return { ok: false, error: "conversion_in_progress" };
  }
  if (to === "direct") {
    const held = await tx.execute<{ user_id: string }>(sql`
      SELECT user_id FROM project_checkouts
       WHERE team_id = ${teamId} AND project_id = ${project.id} ORDER BY user_id`);
    for (const { user_id: userId } of held.rows) await lockWorkspace(tx, { teamId, userId });
    const copies = await projectCheckouts(tx, teamId, project.id);
    const changed = copies.filter((c) => c.changed_files > 0).map((c) => c.user_id);
    if (changed.length > 0) {
      return { ok: false, error: "uncommitted_work", people: await peopleOf(tx, changed) };
    }
    for (const copy of copies) {
      await discard(tx, mounts, { teamId, userId: copy.user_id }, project.id, {
        reason: "saves_directly",
        actorId: viewer.userId,
      });
    }
  }
  await tx
    .update(projects)
    .set({ saveMode: to, updatedAt: new Date() })
    .where(and(eq(projects.teamId, teamId), eq(projects.id, project.id)));
  await recordAudit(tx, {
    action: "project.save_mode_changed",
    teamId,
    target: { projectId: project.id, from, to },
  });
  return { ok: true };
}

async function peopleOf(tx: KaijuTx, ids: readonly string[]): Promise<UncommittedPerson[]> {
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...ids]))
    .orderBy(users.name, users.id);
  return rows;
}

const NAMES_SHOWN = 5;

/** "Ana, Bo and 2 others": who holds the uncommitted changes. */
export function uncommittedMessage(people: readonly UncommittedPerson[]): string {
  const names = people.slice(0, NAMES_SHOWN).map((p) => p.name);
  const more = people.length - names.length;
  const all = more > 0 ? [...names, `${more} ${more === 1 ? "other" : "others"}`] : names;
  const who =
    all.length === 1 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;
  return `${who} ${people.length === 1 ? "has" : "have"} uncommitted changes in a working copy of this project. They need to be committed or discarded before it can save directly.`;
}
