import { sql, type KaijuTx } from "@kaiju/db";

/**
 * The icon of a thread's pinned agent version (KOBE-901): the chip and the Steering panel show it
 * in place of the agent's name. Taken from the version in effect, not the agent's unpublished
 * draft; null without an agent, without an icon, or when the version can't be read.
 */
export async function pinnedVersionIcon(
  tx: KaijuTx,
  pin: {
    readonly teamId: string;
    readonly scope: "team" | "personal" | "gallery" | null;
    readonly agentId: string | null;
    readonly version: number | null;
  },
): Promise<string | null> {
  const { scope, agentId, version } = pin;
  if (scope === null || agentId === null || version === null) return null;
  const res =
    scope === "team"
      ? await tx.execute<{ icon: unknown }>(sql`
          SELECT frontmatter->'icon' AS icon FROM team_agent_versions
           WHERE team_id = ${pin.teamId} AND agent_id = ${agentId} AND version = ${version}`)
      : await tx.execute<{ icon: unknown }>(sql`
          SELECT frontmatter->'icon' AS icon FROM site_agent_versions
           WHERE agent_id = ${agentId} AND version = ${version}`);
  return versionIcon(res.rows[0]?.icon);
}

/** A version frontmatter's `icon` when it is a non-empty string, else null. */
export function versionIcon(icon: unknown): string | null {
  return typeof icon === "string" && icon.trim() !== "" ? icon : null;
}
