import { AGENT_FILE_LIMITS } from "@kaiju/agent-file";
import { sql, type KaijuTx } from "@kaiju/db";

/** A thread's agent pin: the version in effect, not the agent's unpublished draft. */
export interface VersionPin {
  readonly teamId: string;
  readonly scope: "team" | "personal" | "gallery" | null;
  readonly agentId: string | null;
  readonly version: number | null;
}

/** What a member sees of a pinned agent version: its name and icon (KOBE-901, KOBE-905). */
export interface VersionDisplay {
  readonly name: string | null;
  readonly icon: string | null;
}

/**
 * A member-visible agent name for a thread (KOBE-905): the pinned version's, or the agent's own
 * when the thread pins no version (a builder's test thread, which runs the draft). Null without
 * an available agent.
 */
export function pinnedAgentName(
  agent: { readonly frontmatter: { readonly name: string } } | null,
  version: number | null,
  display: VersionDisplay,
): string | null {
  if (agent === null) return null;
  return version === null ? agent.frontmatter.name : display.name;
}

/**
 * The name and icon of a thread's pinned agent version (KOBE-901, KOBE-905): the chip, the
 * Steering panel and the hover card show them. Taken from the version in effect, never the
 * agent's unpublished draft; nulls without an agent or version, or when the version can't be read.
 */
export async function pinnedVersionDisplay(tx: KaijuTx, pin: VersionPin): Promise<VersionDisplay> {
  const { scope, agentId, version } = pin;
  if (scope === null || agentId === null || version === null) return { name: null, icon: null };
  const res =
    scope === "team"
      ? await tx.execute<{ name: unknown; icon: unknown }>(sql`
          SELECT frontmatter->'name' AS name, frontmatter->'icon' AS icon FROM team_agent_versions
           WHERE team_id = ${pin.teamId} AND agent_id = ${agentId} AND version = ${version}`)
      : await tx.execute<{ name: unknown; icon: unknown }>(sql`
          SELECT frontmatter->'name' AS name, frontmatter->'icon' AS icon FROM site_agent_versions
           WHERE agent_id = ${agentId} AND version = ${version}`);
  const row = res.rows[0];
  return {
    name: typeof row?.name === "string" ? row.name : null,
    icon: versionIcon(row?.icon),
  };
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * A version frontmatter's `icon` when it is a non-empty string, else null. Saving refuses an icon
 * over {@link AGENT_FILE_LIMITS.icon} UTF-16 units (`@kaiju/agent-file`); a longer stored value
 * (older rows, direct writes) is clipped here to the cap at a whole grapheme (KOBE-905, KOBE-909),
 * so a flag or a ZWJ emoji is kept whole or dropped, never cut; null when not even one fits.
 */
export function versionIcon(icon: unknown): string | null {
  if (typeof icon !== "string" || icon.trim() === "") return null;
  if (icon.length <= AGENT_FILE_LIMITS.icon) return icon;
  let end = 0;
  for (const { segment, index } of GRAPHEMES.segment(icon)) {
    if (index + segment.length > AGENT_FILE_LIMITS.icon) break;
    end = index + segment.length;
  }
  const out = icon.slice(0, end);
  return out.trim() === "" ? null : out;
}
