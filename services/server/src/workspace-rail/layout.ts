import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import { z } from "zod";

/**
 * The Workspace Rail's sections as the member left them in this Workspace (KOBE-1129, WR-3): which
 * accordion sections are open and each open one's share of the height. One row per member per
 * Workspace in `workspace_rail_layouts` (a team table, `withTeam()`); every statement names the
 * acting member, so no member reads or changes another's layout (there is no id to name). No
 * row: `null`, and the rail applies its first-visit default (Projects and My Files open).
 */

/** A section id: the fixed sections, or `app:<app id>` for a picker app's section. */
export const SECTION_ID = /^(projects|shared-folders|my-files|memory|app:[\x21-\x7e]{1,160})$/;
export const MAX_SECTIONS = 40;
export const MIN_SIZE = 0.05;
export const MAX_SIZE = 100;

const sectionId = z.string().regex(SECTION_ID);

export const workspaceRailLayoutSchema = z.strictObject({
  open: z
    .array(sectionId)
    .max(MAX_SECTIONS)
    .refine((ids) => new Set(ids).size === ids.length, "open sections are unique"),
  sizes: z
    .record(sectionId, z.number().finite().min(MIN_SIZE).max(MAX_SIZE))
    .refine((sizes) => Object.keys(sizes).length <= MAX_SECTIONS, "too many sizes"),
});

export type WorkspaceRailLayout = z.infer<typeof workspaceRailLayoutSchema>;

/** The body cap (bytes): well under the column's 4096-byte CHECK once stored. */
export const WORKSPACE_RAIL_MAX_BODY = 4096;

/** A stored value this build can read, else null (the default applies). */
function readStored(value: unknown): WorkspaceRailLayout | null {
  const parsed = workspaceRailLayoutSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function readWorkspaceRailLayout(
  db: KaijuDb,
  teamId: string,
  userId: string,
): Promise<WorkspaceRailLayout | null> {
  return withTeam(db, teamId, async (tx) => {
    const res = await tx.execute<{ layout: unknown }>(sql`
      SELECT layout FROM workspace_rail_layouts
       WHERE team_id = ${teamId} AND user_id = ${userId}`);
    return readStored(res.rows[0]?.layout);
  });
}

/** Stores the member's whole layout (the client sends it whole; the last save wins). */
export async function storeWorkspaceRailLayout(
  db: KaijuDb,
  teamId: string,
  userId: string,
  layout: WorkspaceRailLayout,
): Promise<WorkspaceRailLayout> {
  return withTeam(db, teamId, async (tx) => {
    await tx.execute(sql`
      INSERT INTO workspace_rail_layouts (team_id, user_id, layout)
      VALUES (${teamId}, ${userId}, ${JSON.stringify(layout)}::jsonb)
      ON CONFLICT (team_id, user_id)
      DO UPDATE SET layout = EXCLUDED.layout, updated_at = now()`);
    return layout;
  });
}
