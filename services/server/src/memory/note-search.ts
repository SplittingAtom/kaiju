import { sql, type KaijuTx } from "@kaiju/db";
import { MEMORY_SEARCH_MAX_RESULTS, type MemoryScope, type MemorySearchHit } from "@kaiju/protocol";
import { viewableBy } from "../projects/access.js";

type HitRow = {
  id: string;
  scope: MemoryScope;
  path: string;
  title: string | null;
  updated_at: Date | string;
};

/** Matches taken before ranking: a member's notes are a few dozen paths. */
const SEARCH_MATCH_MAX = 200;

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Note paths for the command palette (KOBE-1059, spec memory-notes-view MN-9): live notes whose
 * path contains `query` (case-insensitive, `strpos`, so no LIKE wildcards), from the scopes in
 * `scopes` only: `user` = the viewer's own personal notes in the team, never another member's;
 * `project` = notes of the team's projects the viewer may read (`viewableBy`, as
 * `projectMemoryAccess`), archived projects left out. File names starting with the query come
 * first, then newest, then path. Ids, paths and the project's name only, never content. The
 * caller checks the switches and runs it inside `withTeam()`.
 */
export async function searchNotes(
  tx: KaijuTx,
  viewer: { readonly teamId: string; readonly userId: string },
  scopes: readonly MemoryScope[],
  query: string,
  limit: number = MEMORY_SEARCH_MAX_RESULTS,
): Promise<MemorySearchHit[]> {
  if (scopes.length === 0) return [];
  const q = query.toLowerCase();
  const wantUser = scopes.includes("user");
  const wantProject = scopes.includes("project");
  const res = await tx.execute<HitRow>(sql`
    SELECT d.id, d.scope, d.path, p.name AS title, d.updated_at
      FROM memory_docs d
      LEFT JOIN projects p ON p.team_id = d.team_id AND p.id = d.project_id
     WHERE d.team_id = ${viewer.teamId}
       AND d.deleted_at IS NULL
       AND strpos(lower(d.path), ${q}) > 0
       AND (
         (${wantUser} AND d.scope = 'user' AND d.owner_user_id = ${viewer.userId})
         OR (${wantProject} AND d.scope = 'project' AND p.id IS NOT NULL
             AND p.archived_at IS NULL AND ${viewableBy(viewer.userId)})
       )
     LIMIT ${SEARCH_MATCH_MAX}`);
  const cap = Math.min(Math.max(limit, 1), MEMORY_SEARCH_MAX_RESULTS);
  const startsWith = (r: HitRow) => fileName(r.path).toLowerCase().startsWith(q);
  const time = (r: HitRow) => new Date(r.updated_at).getTime();
  return res.rows
    .toSorted(
      (a, b) =>
        Number(startsWith(b)) - Number(startsWith(a)) ||
        time(b) - time(a) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )
    .slice(0, cap)
    .map((r) => ({
      id: r.id,
      scope: r.scope,
      path: r.path,
      title: r.scope === "project" ? r.title : null,
    }));
}
