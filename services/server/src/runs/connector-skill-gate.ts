import { sql, type KaijuTx } from "@kaiju/db";
import type { SkillOmission, SkillRef } from "../resolver/resolve.js";
import type { SkillFacts } from "./resolver-input.js";

/**
 * MS-8 at run start (KOBE-1019; spec mcp-skills §5.2 point 5): a connector skill loads only in a
 * run where its member can use its connector: on in the Workspace (and not removed or disabled),
 * not turned off in the conversation, and with the credential it needs (Site key, Workspace key or
 * the member's own). Otherwise the skill is left out, as an unapproved version is: a skill the
 * agent names is reported (`not_user_connected`), one offered to every run is only listed for the
 * composer's greyed row ({@link ConnectorSkillLeftOut}). Agents that name it get it under the same
 * rules.
 */
export interface ConnectorSkillLeftOut {
  /** The Kaiju name (`<connector>-<skill>`). */
  readonly name: string;
  /** The connector's name, for "needs the HubSpot connector". */
  readonly connector: string;
}

/** Catalog skills among `names` that a connector publishes, with their connector. */
async function boundSkills(
  tx: KaijuTx,
  names: readonly string[],
): Promise<Map<string, { connectorId: string | null; connector: string }>> {
  const out = new Map<string, { connectorId: string | null; connector: string }>();
  if (names.length === 0) return out;
  const { rows } = await tx.execute<{
    name: string;
    connector_id: string | null;
    connector: string | null;
  }>(sql`
    SELECT s.name, c.id AS connector_id, c.name AS connector
      FROM registry_skills s LEFT JOIN connectors c ON c.id = s.connector_id
     WHERE s.publisher::text = 'connector' AND s.name IN (${sql.join(
       names.map((n) => sql`${n}`),
       sql`, `,
     )})`);
  for (const r of rows)
    out.set(r.name, { connectorId: r.connector_id, connector: r.connector ?? "removed" });
  return out;
}

/**
 * Leaves out the catalog skills whose connector the member cannot use in this run. `usable`: the
 * ids of the connectors the run's member can use here (team-enabled, credential, not turned off
 * in the conversation).
 */
export async function gateConnectorSkills(
  tx: KaijuTx,
  facts: SkillFacts,
  usable: ReadonlySet<string>,
): Promise<{ readonly facts: SkillFacts; readonly leftOut: readonly ConnectorSkillLeftOut[] }> {
  const catalogNames = [...facts.required, ...facts.agentCatalog, ...facts.offered]
    .filter((s) => s.source === "catalog")
    .map((s) => s.name);
  const bound = await boundSkills(tx, [...new Set(catalogNames)]);
  if (bound.size === 0) return { facts, leftOut: [] };
  const blocked = (s: SkillRef) => {
    if (s.source !== "catalog") return false;
    const b = bound.get(s.name);
    return b !== undefined && (b.connectorId === null || !usable.has(b.connectorId));
  };
  const leftOut = new Map<string, ConnectorSkillLeftOut>();
  const keep = (list: readonly SkillRef[]) =>
    list.filter((s) => {
      if (!blocked(s)) return true;
      leftOut.set(s.name, { name: s.name, connector: bound.get(s.name)?.connector ?? "" });
      return false;
    });
  const named = facts.agentCatalog
    .filter(blocked)
    .map((s): SkillOmission => ({ name: s.name, reason: "not_user_connected" }));
  return {
    facts: {
      ...facts,
      required: keep(facts.required),
      agentCatalog: keep(facts.agentCatalog),
      offered: keep(facts.offered),
      agentOmissions: [...facts.agentOmissions, ...named],
    },
    leftOut: [...leftOut.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}
