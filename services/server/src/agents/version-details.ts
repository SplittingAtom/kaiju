import {
  and,
  eq,
  inArray,
  or,
  siteAgentVersions,
  teamAgentVersions,
  type KaijuTx,
} from "@kaiju/db";
import { manifestIsDangerous } from "./manifest.js";
import type { AgentRecord } from "./store.js";
import { versionIcon } from "./version-icon.js";

/**
 * What members see of an agent comes from the version in effect, never the agent's unpublished
 * draft (KOBE-901, KOBE-905, KOBE-909): the runnable list and the team default-agent options read
 * it here.
 */

/** A published agent: `version` is its version in effect. */
export interface Published {
  readonly agent: AgentRecord;
  readonly version: number;
}

export interface VersionDetails {
  /** The version's name and description (KOBE-905), not the unpublished draft's. */
  readonly name: string;
  readonly description?: string;
  readonly model: string | null;
  readonly starters: readonly string[];
  readonly dangerous: boolean;
  /** The version's icon (KOBE-901), not the unpublished draft's. */
  readonly icon: string | null;
}

/**
 * The member-visible fields of each agent's version in effect, by agent id (one query per table).
 * An agent whose version row is missing or has no string name is absent from the map.
 */
export async function versionDetails(
  tx: KaijuTx,
  page: readonly Published[],
): Promise<Map<string, VersionDetails>> {
  const out = new Map<string, VersionDetails>();
  for (const [t, inTable] of [
    [teamAgentVersions, page.filter((p) => p.agent.scope === "team")],
    [siteAgentVersions, page.filter((p) => p.agent.scope !== "team")],
  ] as const) {
    if (inTable.length === 0) continue;
    const rows = await tx
      .select({ agentId: t.agentId, frontmatter: t.frontmatter, toolManifest: t.toolManifest })
      .from(t)
      .where(
        and(
          inArray(
            t.agentId,
            inTable.map((p) => p.agent.id),
          ),
          or(...inTable.map((p) => and(eq(t.agentId, p.agent.id), eq(t.version, p.version)))),
        ),
      );
    for (const r of rows) {
      const { name, description, model, starters, icon } = r.frontmatter as {
        name?: unknown;
        description?: unknown;
        model?: unknown;
        starters?: unknown;
        icon?: unknown;
      };
      if (typeof name !== "string") continue;
      out.set(r.agentId, {
        name,
        ...(typeof description === "string" ? { description } : {}),
        model: typeof model === "string" ? model : null,
        starters: Array.isArray(starters)
          ? starters.filter((s): s is string => typeof s === "string")
          : [],
        dangerous: manifestIsDangerous(r.toolManifest),
        icon: versionIcon(icon),
      });
    }
  }
  return out;
}
