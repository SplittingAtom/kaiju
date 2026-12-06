import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { readLastRefresh, type LastRefresh } from "./last-refresh.js";
import { readWorkspaceSmartStarters, type WorkspaceSmartStarters } from "./settings.js";

/**
 * What a Workspace admin sees and curates in Team console › Smart Starters (KOBE-896, spec
 * docs/specs/smart-starters.md SSD5): the generated suggestions (hidden ones included), the
 * admin's own pinned starters, the popular resources with their counts, and the last refresh.
 * Curation: hide a generated suggestion (it stays hidden while the job keeps producing it) or show
 * it again; add a starter of the admin's own wording (always pinned, shown first, never counted);
 * delete one. Every change is audited (`team.smart_starter_curated`, the id only).
 *
 * The preview names resources by what the admin can see in the console anyway (project names,
 * file paths, connector and tool names); it is not filtered per viewer, the chips are (SS3).
 */

/** At most this many admin starters per Workspace: only 4 chips are ever shown (SSD4). */
export const ADMIN_STARTERS_MAX = 4;

export interface PreviewStarter {
  readonly id: string;
  readonly origin: "generated" | "admin";
  readonly label: string;
  readonly prompt: string;
  readonly member_count: number | null;
  readonly pinned: boolean;
  readonly hidden: boolean;
  readonly generated_at: string | null;
  readonly created_at: string;
}

export interface PreviewResource {
  readonly id: string;
  readonly kind: "project" | "project_file" | "connector";
  /** The project's or connector's name; null once it is gone. */
  readonly name: string | null;
  /** A project file's path, or a connector's tool or table. */
  readonly detail: string | null;
  readonly use_count: number;
  readonly member_count: number;
  readonly last_used_at: string;
}

export interface SmartStartersPreview {
  readonly settings: WorkspaceSmartStarters;
  readonly last_refresh: LastRefresh | null;
  readonly starters: readonly PreviewStarter[];
  readonly resources: readonly PreviewResource[];
}

const iso = (v: unknown): string => new Date(v as string).toISOString();

async function readStarters(tx: KaijuTx, teamId: string): Promise<PreviewStarter[]> {
  const res = await tx.execute<{
    id: string;
    origin: "generated" | "admin";
    label: string;
    prompt: string;
    member_count: number | null;
    pinned: boolean;
    hidden: boolean;
    generated_at: string | null;
    created_at: string;
  }>(sql`
    SELECT id, origin, label, prompt, member_count, pinned, hidden_at IS NOT NULL AS hidden,
           generated_at, created_at
      FROM smart_starters
     WHERE team_id = ${teamId}
     ORDER BY (origin = 'admin') DESC, pinned DESC, hidden_at IS NOT NULL,
              member_count DESC NULLS LAST, created_at, id`);
  return res.rows.map((r) => ({
    ...r,
    generated_at: r.generated_at === null ? null : iso(r.generated_at),
    created_at: iso(r.created_at),
  }));
}

async function readResources(tx: KaijuTx, teamId: string): Promise<PreviewResource[]> {
  const res = await tx.execute<{
    id: string;
    kind: "project" | "project_file" | "connector";
    name: string | null;
    detail: string | null;
    use_count: number;
    member_count: number;
    last_used_at: string;
  }>(sql`
    SELECT r.id, r.kind, COALESCE(p.name, c.name) AS name, COALESCE(r.path, r.item) AS detail,
           r.use_count, r.member_count, r.last_used_at
      FROM smart_starter_resources r
      LEFT JOIN projects p ON p.team_id = r.team_id AND p.id = r.project_id
      LEFT JOIN connectors c ON c.id = r.connector_id
     WHERE r.team_id = ${teamId}
     ORDER BY r.member_count DESC, r.use_count DESC, r.last_used_at DESC, r.id
     LIMIT 100`);
  return res.rows.map((r) => ({ ...r, last_used_at: iso(r.last_used_at) }));
}

export async function readPreview(db: KaijuDb, teamId: string): Promise<SmartStartersPreview> {
  return withTeam(db, teamId, async (tx) => ({
    settings: await readWorkspaceSmartStarters(tx, teamId),
    last_refresh: await readLastRefresh(tx, teamId),
    starters: await readStarters(tx, teamId),
    resources: await readResources(tx, teamId),
  }));
}

export type CurationResult =
  | { readonly ok: true; readonly starter: PreviewStarter }
  | { readonly ok: false; readonly code: "not_found" | "not_generated" | "not_admin" | "too_many" };

type Curator = { readonly teamId: string; readonly userId: string };

async function starterById(
  tx: KaijuTx,
  teamId: string,
  id: string,
): Promise<PreviewStarter | undefined> {
  return (await readStarters(tx, teamId)).find((s) => s.id === id);
}

/** Hides a generated suggestion (`hidden`) or shows it again; audited when it changed. */
export async function setHidden(
  db: KaijuDb,
  who: Curator,
  starterId: string,
  hidden: boolean,
): Promise<CurationResult> {
  return withTeam(db, who.teamId, async (tx) => {
    const current = await starterById(tx, who.teamId, starterId);
    if (!current) return { ok: false, code: "not_found" } as const;
    if (current.origin !== "generated") return { ok: false, code: "not_generated" } as const;
    if (current.hidden === hidden) return { ok: true, starter: current } as const;
    await tx.execute(sql`
      UPDATE smart_starters
         SET hidden_at = ${hidden ? sql`now()` : sql`NULL`},
             hidden_by = ${hidden ? who.userId : null},
             updated_at = now()
       WHERE team_id = ${who.teamId} AND id = ${starterId}`);
    await recordAudit(tx, {
      action: "team.smart_starter_curated",
      teamId: who.teamId,
      target: { starterId, change: hidden ? "hidden" : "unhidden" },
    });
    return { ok: true, starter: { ...current, hidden } } as const;
  });
}

/** Adds a starter of the admin's own wording: always pinned, never counted (SSD5). */
export async function createAdminStarter(
  db: KaijuDb,
  who: Curator,
  text: { readonly label: string; readonly prompt: string },
): Promise<CurationResult> {
  return withTeam(db, who.teamId, async (tx) => {
    // Serialise concurrent adds of one Workspace so the cap holds.
    await tx.execute(sql`SELECT 1 FROM teams WHERE id = ${who.teamId} FOR NO KEY UPDATE`);
    const counted = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM smart_starters
       WHERE team_id = ${who.teamId} AND origin = 'admin'`);
    if ((counted.rows[0]?.n ?? 0) >= ADMIN_STARTERS_MAX) {
      return { ok: false, code: "too_many" } as const;
    }
    const res = await tx.execute<{ id: string }>(sql`
      INSERT INTO smart_starters (team_id, origin, label, prompt, pinned, created_by)
      VALUES (${who.teamId}, 'admin', ${text.label}, ${text.prompt}, true, ${who.userId})
      RETURNING id`);
    const id = res.rows[0]?.id;
    if (id === undefined) throw new Error("smart starter not inserted");
    await recordAudit(tx, {
      action: "team.smart_starter_curated",
      teamId: who.teamId,
      target: { starterId: id, change: "created" },
    });
    const starter = await starterById(tx, who.teamId, id);
    if (!starter) throw new Error("smart starter not found after insert");
    return { ok: true, starter } as const;
  });
}

/** Deletes an admin starter; a generated suggestion is hidden instead, never deleted. */
export async function deleteAdminStarter(
  db: KaijuDb,
  who: Curator,
  starterId: string,
): Promise<CurationResult> {
  return withTeam(db, who.teamId, async (tx) => {
    const current = await starterById(tx, who.teamId, starterId);
    if (!current) return { ok: false, code: "not_found" } as const;
    if (current.origin !== "admin") return { ok: false, code: "not_admin" } as const;
    await tx.execute(sql`
      DELETE FROM smart_starters WHERE team_id = ${who.teamId} AND id = ${starterId}`);
    await recordAudit(tx, {
      action: "team.smart_starter_curated",
      teamId: who.teamId,
      target: { starterId, change: "deleted" },
    });
    return { ok: true, starter: current } as const;
  });
}
