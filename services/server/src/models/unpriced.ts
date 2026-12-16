import { sql, withTeam, type KaijuDb } from "@kaiju/db";

/**
 * Catalog aliases without input and output prices (KOBE-977, MP-4): their calls cost $0, so a
 * dollar budget does not cap them (token budgets still do). With `teamId`, only the ones that
 * Workspace enabled (read under its RLS).
 */
export async function unpricedModels(db: KaijuDb, teamId?: string): Promise<string[]> {
  if (teamId === undefined) {
    const res = await db.execute<{ alias: string }>(
      sql`SELECT alias FROM model_catalog WHERE input_usd_per_mtok IS NULL ORDER BY alias`,
    );
    return res.rows.map((r) => r.alias);
  }
  return withTeam(db, teamId, async (tx) => {
    const res = await tx.execute<{ alias: string }>(sql`
      SELECT c.alias FROM model_catalog c
        JOIN team_models t ON t.team_id = ${teamId}::uuid AND t.alias = c.alias
       WHERE c.input_usd_per_mtok IS NULL
       ORDER BY c.alias`);
    return res.rows.map((r) => r.alias);
  });
}
