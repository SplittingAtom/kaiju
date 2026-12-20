import {
  and,
  asc,
  connectorPrompts,
  connectors,
  eq,
  inArray,
  isNotNull,
  isNull,
  parseConnectorPromptDefinition,
  parseProposedConnectorPrompt,
  sql,
  teamConnectors,
  withTeam,
  type ConnectorPromptDefinition,
  type ConnectorPromptState,
  type KaijuDb,
  type KaijuTx,
  type ProposedConnectorPrompt,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import type { PromptDrift, StoredPrompt } from "./prompts.js";

/**
 * `connector_prompts` reads and writes (KOBE-988, MCP-6), and each Workspace's enabled prompts
 * (`team_connectors.enabled_prompts`). The prompt rows are site-wide (no team data, no RLS); the
 * Workspace part runs in `withTeam()`. Only `approved` prompts of active connectors the Workspace
 * enabled are ever offered to its members.
 */

type Db = KaijuDb | KaijuTx;

/** A connector's prompts for drift (`forUpdate`: row locks, inside the drift transaction). */
export async function loadPrompts(
  db: Db,
  connectorId: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<StoredPrompt[]> {
  const query = db
    .select({
      id: connectorPrompts.id,
      name: connectorPrompts.name,
      pinnedHash: connectorPrompts.pinnedHash,
      state: connectorPrompts.state,
      proposed: connectorPrompts.proposed,
    })
    .from(connectorPrompts)
    .where(eq(connectorPrompts.connectorId, connectorId))
    .orderBy(asc(connectorPrompts.name));
  const rows = options.forUpdate ? await query.for("update") : await query;
  return rows.map((r) => ({
    ...r,
    // A stored proposal that no longer parses is dropped: the next listing proposes again.
    proposed: r.proposed === null ? null : (parseProposedConnectorPrompt(r.proposed) ?? null),
  }));
}

/** Writes a drift pass: inserts, updates, deletes; moves `listed_at` of every listed row. */
export async function writePromptDrift(
  tx: KaijuTx,
  connectorId: string,
  drift: PromptDrift,
): Promise<void> {
  const seen: string[] = [];
  for (const w of drift.writes) {
    switch (w.kind) {
      case "seen":
        seen.push(w.id);
        break;
      case "insert":
        await tx.insert(connectorPrompts).values({
          connectorId,
          name: w.live.definition.name,
          definition: w.live.definition,
          pinnedHash: w.live.hash,
          state: "proposed",
        });
        break;
      case "update":
        await tx
          .update(connectorPrompts)
          .set({
            state: w.state,
            proposed: w.proposed,
            ...(w.definition === undefined
              ? {}
              : { definition: w.definition.definition, pinnedHash: w.definition.hash }),
            listedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(connectorPrompts.id, w.id));
        break;
      case "delete":
        await tx.delete(connectorPrompts).where(eq(connectorPrompts.id, w.id));
        break;
    }
  }
  if (seen.length > 0) {
    await tx
      .update(connectorPrompts)
      .set({ listedAt: sql`now()` })
      .where(inArray(connectorPrompts.id, seen));
  }
}

/** Removes every prompt of a connector (its URL changed: a different server). */
export async function dropPrompts(tx: KaijuTx, connectorId: string): Promise<void> {
  await tx.delete(connectorPrompts).where(eq(connectorPrompts.connectorId, connectorId));
}

// ── Site admin review ─────────────────────────────────────────────────────────────────────────

export interface PromptReviewView {
  readonly name: string;
  readonly state: ConnectorPromptState;
  /** The pinned definition (the approved one; for a proposed or rejected row the listed one). */
  readonly definition: ConnectorPromptDefinition | null;
  readonly hash: string;
  /** A drifted row's live definition awaiting review. */
  readonly proposed: ProposedConnectorPrompt | null;
  readonly reviewedAt: string | null;
  readonly listedAt: string;
}

/** A connector's prompts for the Site admin's review; undefined when it is not registered. */
export async function reviewConnectorPrompts(
  db: KaijuDb,
  connectorId: string,
): Promise<{ prompts: PromptReviewView[]; skipped: string | null } | undefined> {
  const [connector] = await db
    .select({ skipped: connectors.promptsSkipped })
    .from(connectors)
    .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
  if (!connector) return undefined;
  const rows = await db
    .select()
    .from(connectorPrompts)
    .where(eq(connectorPrompts.connectorId, connectorId))
    .orderBy(asc(connectorPrompts.name));
  return {
    skipped: connector.skipped,
    prompts: rows.map((r) => ({
      name: r.name,
      state: r.state,
      definition: parseConnectorPromptDefinition(r.definition) ?? null,
      hash: r.pinnedHash,
      proposed: r.proposed === null ? null : (parseProposedConnectorPrompt(r.proposed) ?? null),
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      listedAt: r.listedAt.toISOString(),
    })),
  };
}

export type ReviewError = "not_found" | "stale" | "not_pending";

/**
 * A Site admin approves or rejects one prompt definition, named by the hash they reviewed: a
 * proposed (or rejected) row's pinned definition, or a drifted row's proposed one. Another hash
 * is `stale` (it changed again). Approving a drifted row pins the proposal; rejecting it keeps
 * the old approval held (still drifted, offered nowhere) until the server changes again.
 */
export async function reviewConnectorPrompt(
  db: KaijuDb,
  connectorId: string,
  input: { readonly name: string; readonly hash: string; readonly decision: "approve" | "reject" },
  adminId: string,
): Promise<
  | { readonly ok: true; readonly state: ConnectorPromptState }
  | { readonly ok: false; readonly error: ReviewError }
> {
  return db.transaction(async (tx) => {
    const [connector] = await tx
      .select({ name: connectors.name })
      .from(connectors)
      .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
    if (!connector) return { ok: false, error: "not_found" } as const;
    const [row] = await tx
      .select()
      .from(connectorPrompts)
      .where(
        and(eq(connectorPrompts.connectorId, connectorId), eq(connectorPrompts.name, input.name)),
      )
      .for("update");
    if (!row) return { ok: false, error: "not_found" } as const;
    const proposed = row.proposed === null ? undefined : parseProposedConnectorPrompt(row.proposed);
    const reviewable =
      row.state === "drifted"
        ? proposed?.hash
        : row.state === "approved"
          ? undefined
          : row.pinnedHash;
    if (reviewable === undefined) return { ok: false, error: "not_pending" } as const;
    if (reviewable !== input.hash) return { ok: false, error: "stale" } as const;
    if (input.decision === "approve" && row.state === "rejected") {
      // A rejected definition is approved only after it was proposed again (a new listing).
      return { ok: false, error: "not_pending" } as const;
    }
    if (input.decision === "reject" && row.state === "rejected") {
      return { ok: false, error: "not_pending" } as const;
    }
    const reviewed = { reviewedBy: adminId, reviewedAt: sql`now()`, updatedAt: sql`now()` };
    let state: ConnectorPromptState;
    if (input.decision === "approve") {
      state = "approved";
      await tx
        .update(connectorPrompts)
        .set({
          state,
          proposed: null,
          ...(row.state === "drifted" && proposed
            ? { definition: proposed.definition, pinnedHash: proposed.hash }
            : {}),
          ...reviewed,
        })
        .where(eq(connectorPrompts.id, row.id));
    } else if (row.state === "drifted") {
      // The live definition is refused; the old approval stays held (offered nowhere).
      state = "drifted";
      await tx.update(connectorPrompts).set(reviewed).where(eq(connectorPrompts.id, row.id));
    } else {
      state = "rejected";
      await tx
        .update(connectorPrompts)
        .set({ state, ...reviewed })
        .where(eq(connectorPrompts.id, row.id));
    }
    await recordAudit(tx, {
      action: "mcp.connector.prompt_reviewed",
      target: {
        connectorId,
        name: connector.name,
        command: row.name,
        decision: input.decision === "approve" ? "approved" : "rejected",
        hash: input.hash,
      },
    });
    return { ok: true, state } as const;
  });
}

// ── Workspace: enablement and use ───────────────────────────────────────────────────────────────

export interface TeamPromptView {
  readonly connectorId: string;
  readonly connectorName: string;
  readonly name: string;
  readonly definition: ConnectorPromptDefinition;
  readonly enabled: boolean;
}

/**
 * The approved prompts of every active connector the team enabled, each with whether the team
 * enabled it (a Workspace admin's list; members use the enabled ones).
 */
export async function teamPrompts(db: KaijuDb, teamId: string): Promise<TeamPromptView[]> {
  return withTeam(db, teamId, async (tx) => {
    const rows = await tx
      .select({
        connectorId: connectors.id,
        connectorName: connectors.name,
        name: connectorPrompts.name,
        definition: connectorPrompts.definition,
        enabled: sql<boolean>`${connectorPrompts.name} = ANY(${teamConnectors.enabledPrompts})`,
      })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .innerJoin(connectorPrompts, eq(connectorPrompts.connectorId, connectors.id))
      .where(
        and(
          eq(teamConnectors.teamId, teamId),
          eq(connectors.status, "active"),
          isNull(connectors.deletedAt),
          isNotNull(connectors.toolsHash),
          eq(connectorPrompts.state, "approved"),
        ),
      )
      .orderBy(asc(connectors.name), asc(connectorPrompts.name));
    return rows.flatMap((r) => {
      const definition = parseConnectorPromptDefinition(r.definition);
      return definition ? [{ ...r, definition, enabled: r.enabled === true }] : [];
    });
  });
}

/** One enabled, approved prompt of `connectorId` in the team, with the connector's URL. */
export async function usablePrompt(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  name: string,
): Promise<
  | {
      readonly connector: {
        readonly id: string;
        readonly name: string;
        readonly url: string;
        readonly authKind: string;
      };
      readonly definition: ConnectorPromptDefinition;
    }
  | undefined
> {
  return withTeam(db, teamId, async (tx) => {
    const [row] = await tx
      .select({
        id: connectors.id,
        name: connectors.name,
        url: connectors.url,
        authKind: connectors.authKind,
        definition: connectorPrompts.definition,
      })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .innerJoin(connectorPrompts, eq(connectorPrompts.connectorId, connectors.id))
      .where(
        and(
          eq(teamConnectors.teamId, teamId),
          eq(teamConnectors.connectorId, connectorId),
          eq(connectors.status, "active"),
          isNull(connectors.deletedAt),
          isNotNull(connectors.toolsHash),
          eq(connectorPrompts.name, name),
          eq(connectorPrompts.state, "approved"),
          sql`${connectorPrompts.name} = ANY(${teamConnectors.enabledPrompts})`,
        ),
      );
    if (!row) return undefined;
    const definition = parseConnectorPromptDefinition(row.definition);
    if (!definition) return undefined;
    const { definition: _d, ...connector } = row;
    return { connector, definition };
  });
}

export type EnableError = "not_enabled" | "unknown_prompt";

/**
 * A Workspace admin sets which approved prompts of a connector the team offers (replacing the
 * list). Only approved prompts of a connector the team enabled; audited when the list changes.
 */
export async function setTeamPrompts(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  names: readonly string[],
): Promise<
  | { readonly ok: true; readonly enabled: string[] }
  | { readonly ok: false; readonly error: EnableError }
> {
  const wanted = [...new Set(names)].sort();
  return withTeam(db, teamId, async (tx) => {
    const [row] = await tx
      .select({ name: connectors.name, before: teamConnectors.enabledPrompts })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .where(and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId)))
      .for("update", { of: teamConnectors });
    if (!row) return { ok: false, error: "not_enabled" } as const;
    if (wanted.length > 0) {
      const approved = await tx
        .select({ name: connectorPrompts.name })
        .from(connectorPrompts)
        .where(
          and(
            eq(connectorPrompts.connectorId, connectorId),
            eq(connectorPrompts.state, "approved"),
            inArray(connectorPrompts.name, wanted),
          ),
        );
      if (approved.length !== wanted.length) return { ok: false, error: "unknown_prompt" } as const;
    }
    const before = [...row.before].sort();
    if (before.join("\n") !== wanted.join("\n")) {
      await tx
        .update(teamConnectors)
        .set({ enabledPrompts: wanted })
        .where(and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId)));
      await recordAudit(tx, {
        action: "mcp.connector.prompts_team_changed",
        teamId,
        target: { connectorId, name: row.name, commands: wanted },
      });
    }
    return { ok: true, enabled: wanted } as const;
  });
}
