import { eq, teamMembers, teams, withTeam, type KaijuDb } from "@kaiju/db";
import type { TeamRef } from "../../sandbox/manifests.js";

/**
 * The Workspace a Site admin names to run a gallery agent's Orbit in (KOBE-94, KOBE-1033): one
 * they belong to and that is active. "not_found" for anything else, one answer for "no such
 * Workspace", "not yours" and "in deletion" (no probing of Workspaces).
 */
export async function hostTeam(
  db: KaijuDb,
  userId: string,
  teamId: string,
): Promise<TeamRef | "not_found"> {
  const [team] = await db
    .select({ id: teams.id, slug: teams.slug, state: teams.state })
    .from(teams)
    .where(eq(teams.id, teamId));
  if (!team || team.state !== "active") return "not_found";
  const member = await withTeam(db, team.id, async (tx) => {
    const rows = await tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.userId, userId));
    return rows.length > 0;
  });
  return member ? { id: team.id, slug: team.slug } : "not_found";
}

/** A Workspace's name, for Publish…'s reach (the member's own or one their agent is used in). */
export async function teamNameOf(db: KaijuDb, teamId: string): Promise<string> {
  const [row] = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, teamId));
  return row?.name ?? "";
}
