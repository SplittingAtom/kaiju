/**
 * Puts a project on Review changes, as projects were created before KOBE-1203: for the suites
 * about checkouts and commits. Straight in the database, so there is no audit row.
 */
export const reviewChanges = (
  admin: { query(text: string, values: unknown[]): Promise<unknown> },
  projectId: string,
) => admin.query(`UPDATE projects SET save_mode = 'review' WHERE id = $1`, [projectId]);
