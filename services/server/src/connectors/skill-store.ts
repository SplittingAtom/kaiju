import {
  and,
  connectorSkills,
  connectorSkillFileSchema,
  eq,
  inArray,
  parseProposedConnectorSkill,
  sql,
  type ConnectorSkillFile,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { SkillDrift, StoredSkill } from "./skills.js";

/**
 * `connector_skills` reads and writes (KOBE-1017, MS-B). Site-wide (no team data, no RLS). The
 * refresh writes drift under the connector's row lock (refresh.ts).
 */

type Db = KaijuDb | KaijuTx;

const columns = {
  uri: connectorSkills.uri,
  name: connectorSkills.name,
  frontmatter: connectorSkills.frontmatter,
  manifest: connectorSkills.manifest,
  manifestHash: connectorSkills.manifestHash,
  state: connectorSkills.state,
  proposed: connectorSkills.proposed,
  approvedVersionId: connectorSkills.approvedVersionId,
  declinedReason: connectorSkills.declinedReason,
  rejectedHash: connectorSkills.rejectedHash,
};

type Row = Pick<typeof connectorSkills.$inferSelect, keyof typeof columns>;

const manifestOf = (value: unknown): ConnectorSkillFile[] =>
  Array.isArray(value)
    ? value.flatMap((f: unknown) => {
        const parsed = connectorSkillFileSchema.safeParse(f);
        return parsed.success ? [parsed.data] : [];
      })
    : [];

function toStored(row: Row): StoredSkill {
  const proposed = row.proposed === null ? undefined : parseProposedConnectorSkill(row.proposed);
  return {
    uri: row.uri,
    name: row.name,
    frontmatter: row.frontmatter,
    manifest: manifestOf(row.manifest),
    manifestHash: row.manifestHash,
    state: row.state,
    approved: row.approvedVersionId !== null,
    // A stored proposal that no longer parses reads as one Kaiju declines (never approvable).
    ...(row.proposed === null ? {} : { proposed: proposed ?? { declined: "invalid" as const } }),
    ...(row.declinedReason === null ? {} : { declinedReason: row.declinedReason }),
    ...(row.rejectedHash === null ? {} : { rejectedHash: row.rejectedHash }),
  };
}

/** A connector's skills (`forUpdate`: row locks, inside the drift transaction). */
export async function loadSkills(
  db: Db,
  connectorId: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<StoredSkill[]> {
  const query = db
    .select(columns)
    .from(connectorSkills)
    .where(eq(connectorSkills.connectorId, connectorId))
    .orderBy(connectorSkills.uri);
  const rows = options.forUpdate ? await query.for("update") : await query;
  return rows.map(toStored);
}

/** Writes a drift pass: upserts the rows that changed, moves `listed_at` of listed ones. */
export async function writeSkillDrift(
  tx: KaijuTx,
  connectorId: string,
  drift: SkillDrift,
): Promise<void> {
  for (const w of drift.writes) {
    const set = {
      name: w.name,
      frontmatter: w.frontmatter,
      manifest: [...w.manifest],
      manifestHash: w.manifestHash,
      state: w.state,
      proposed: w.proposed,
      declinedReason: w.declinedReason,
    };
    // An update first: an approved row's insert values would fail its CHECK before any
    // ON CONFLICT could apply (a new row is never approved).
    const updated = await tx
      .update(connectorSkills)
      .set({ ...set, updatedAt: sql`now()` })
      .where(and(eq(connectorSkills.connectorId, connectorId), eq(connectorSkills.uri, w.uri)))
      .returning({ uri: connectorSkills.uri });
    if (updated.length === 0) {
      await tx.insert(connectorSkills).values({ connectorId, uri: w.uri, ...set });
    }
  }
  if (drift.listed.length > 0) {
    await tx
      .update(connectorSkills)
      .set({ listedAt: sql`now()` })
      .where(
        and(
          eq(connectorSkills.connectorId, connectorId),
          inArray(connectorSkills.uri, [...drift.listed]),
        ),
      );
  }
}

/** Removes every skill of a connector (its URL changed: a different server). */
export async function dropSkills(tx: KaijuTx, connectorId: string): Promise<void> {
  await tx.delete(connectorSkills).where(eq(connectorSkills.connectorId, connectorId));
}
