import {
  and,
  asc,
  connectorResourceTemplates,
  connectors,
  eq,
  inArray,
  isNotNull,
  isNull,
  parseProposedResourceTemplate,
  parseResourceTemplateDefinition,
  sql,
  teamConnectors,
  withTeam,
  type AuditActor,
  type ConnectorResourceTemplateDefinition,
  type ConnectorResourceTemplateState,
  type KaijuDb,
  type KaijuTx,
  type ProposedResourceTemplate,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import type { StoredTemplate, TemplateDrift } from "./resource-templates.js";

/**
 * Connector resources for agents (KOBE-1119, RS-1): `connector_resource_templates` reads and
 * writes, the Site switch (`connectors.resources_enabled`, CR-1, off by default) and each
 * Workspace's switch (`team_connectors.resources_enabled`, CR-3, on by default). The template rows
 * are site-wide (no team data, no RLS); the Workspace part runs in `withTeam()`.
 */

type Db = KaijuDb | KaijuTx;

/** A connector's templates for drift (`forUpdate`: row locks, inside the drift transaction). */
export async function loadTemplates(
  db: Db,
  connectorId: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<StoredTemplate[]> {
  const query = db
    .select({
      id: connectorResourceTemplates.id,
      uriTemplate: connectorResourceTemplates.uriTemplate,
      pinnedHash: connectorResourceTemplates.pinnedHash,
      state: connectorResourceTemplates.state,
      approvedAt: connectorResourceTemplates.approvedAt,
      proposed: connectorResourceTemplates.proposed,
    })
    .from(connectorResourceTemplates)
    .where(eq(connectorResourceTemplates.connectorId, connectorId))
    .orderBy(asc(connectorResourceTemplates.uriTemplate));
  const rows = options.forUpdate ? await query.for("update") : await query;
  return rows.map((r) => ({
    ...r,
    // A stored proposal that no longer parses is dropped: the next listing proposes again.
    proposed: r.proposed === null ? null : (parseProposedResourceTemplate(r.proposed) ?? null),
  }));
}

/**
 * Which rows of `connector_resource_templates rt` wait for a Site admin (KOBE-1122): new ones
 * (`pending`) and approvals the server changed since (`disabled` with a proposal, once approved).
 * One a Site admin turned off waits for nobody, even when its server changed it. Shared by the
 * registry's count and the Site's "Needs your attention".
 */
export const RESOURCE_TEMPLATE_WAITING = sql`(rt.state = 'pending' OR (rt.state = 'disabled' AND rt.proposed IS NOT NULL AND rt.approved_at IS NOT NULL))`;

/** Writes a drift pass: inserts, updates, deletes; moves `listed_at` of every listed row. */
export async function writeTemplateDrift(
  tx: KaijuTx,
  connectorId: string,
  drift: TemplateDrift,
): Promise<void> {
  const seen: string[] = [];
  for (const w of drift.writes) {
    switch (w.kind) {
      case "seen":
        seen.push(w.id);
        break;
      case "insert":
        await tx.insert(connectorResourceTemplates).values({
          connectorId,
          uriTemplate: w.live.definition.uriTemplate,
          definition: w.live.definition,
          pinnedHash: w.live.hash,
          state: "pending",
        });
        break;
      case "update":
        await tx
          .update(connectorResourceTemplates)
          .set({
            state: w.state,
            proposed: w.proposed,
            ...(w.definition === undefined
              ? {}
              : { definition: w.definition.definition, pinnedHash: w.definition.hash }),
            listedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(connectorResourceTemplates.id, w.id));
        break;
      case "delete":
        await tx.delete(connectorResourceTemplates).where(eq(connectorResourceTemplates.id, w.id));
        break;
    }
  }
  if (seen.length > 0) {
    await tx
      .update(connectorResourceTemplates)
      .set({ listedAt: sql`now()` })
      .where(inArray(connectorResourceTemplates.id, seen));
  }
}

/** Removes every template of a connector and forgets its count (its URL changed: another server). */
export async function dropResourceTemplates(tx: KaijuTx, connectorId: string): Promise<void> {
  await tx
    .delete(connectorResourceTemplates)
    .where(eq(connectorResourceTemplates.connectorId, connectorId));
}

// ── Site admin: the switch and the review ───────────────────────────────────────────────────────

/** The Site switch as set; undefined: no such registered (non-built-in) connector. */
export async function setResourcesEnabled(
  db: KaijuDb,
  connectorId: string,
  enabled: boolean,
  actor?: AuditActor,
): Promise<boolean | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: connectors.name, enabled: connectors.resourcesEnabled })
      .from(connectors)
      .where(
        and(
          eq(connectors.id, connectorId),
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
        ),
      )
      .for("update");
    if (!row) return undefined;
    if (row.enabled !== enabled) {
      await tx
        .update(connectors)
        .set({ resourcesEnabled: enabled, updatedAt: sql`now()` })
        .where(eq(connectors.id, connectorId));
      await recordAudit(tx, {
        action: "mcp.connector.resources_set",
        ...(actor === undefined ? {} : { actor }),
        target: { connectorId, name: row.name, enabled },
      });
    }
    return enabled;
  });
}

export interface TemplateReviewView {
  readonly id: string;
  readonly uriTemplate: string;
  readonly state: ConnectorResourceTemplateState;
  /** The pinned definition (the approved one; for a pending row the listed one). */
  readonly definition: ConnectorResourceTemplateDefinition | null;
  readonly hash: string;
  /** A drifted row's live definition awaiting review (View diff against `definition`). */
  readonly proposed: ProposedResourceTemplate | null;
  readonly approvedAt: string | null;
  readonly listedAt: string;
}

export interface ResourcesReview {
  readonly enabled: boolean;
  /** Resources the last check listed (count only), or null before the first check. */
  readonly listed: number | null;
  readonly skipped: string | null;
  readonly templates: TemplateReviewView[];
}

/** A connector's resources for the Site admin's review; undefined when it is not registered. */
export async function reviewConnectorResources(
  db: KaijuDb,
  connectorId: string,
): Promise<ResourcesReview | undefined> {
  const [connector] = await db
    .select({
      enabled: connectors.resourcesEnabled,
      listed: connectors.resourcesListed,
      skipped: connectors.resourcesSkipped,
    })
    .from(connectors)
    .where(
      and(eq(connectors.id, connectorId), isNull(connectors.deletedAt), isNull(connectors.builtin)),
    );
  if (!connector) return undefined;
  const rows = await db
    .select()
    .from(connectorResourceTemplates)
    .where(eq(connectorResourceTemplates.connectorId, connectorId))
    .orderBy(asc(connectorResourceTemplates.uriTemplate));
  return {
    ...connector,
    templates: rows.map((r) => ({
      id: r.id,
      uriTemplate: r.uriTemplate,
      state: r.state,
      definition: parseResourceTemplateDefinition(r.definition) ?? null,
      hash: r.pinnedHash,
      proposed: r.proposed === null ? null : (parseProposedResourceTemplate(r.proposed) ?? null),
      approvedAt: r.approvedAt?.toISOString() ?? null,
      listedAt: r.listedAt.toISOString(),
    })),
  };
}

export type TemplateReviewError = "not_found" | "stale" | "not_pending";

/**
 * A Site admin approves or disables one template definition, named by the hash they reviewed: a
 * pending (or admin-disabled) row's pinned definition, or a drifted row's proposed one; another
 * hash is `stale` (it changed again). Approving a drifted row pins the proposal. Disabling turns
 * any row off (a drifted one keeps its proposal for a later approval).
 */
export async function reviewResourceTemplate(
  db: KaijuDb,
  connectorId: string,
  input: {
    readonly templateId: string;
    readonly hash: string;
    readonly decision: "approve" | "disable";
  },
  adminId: string,
): Promise<
  | { readonly ok: true; readonly state: ConnectorResourceTemplateState }
  | { readonly ok: false; readonly error: TemplateReviewError }
> {
  return db.transaction(async (tx) => {
    const [connector] = await tx
      .select({ name: connectors.name })
      .from(connectors)
      .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
    if (!connector) return { ok: false, error: "not_found" } as const;
    const [row] = await tx
      .select()
      .from(connectorResourceTemplates)
      .where(
        and(
          eq(connectorResourceTemplates.connectorId, connectorId),
          eq(connectorResourceTemplates.id, input.templateId),
        ),
      )
      .for("update");
    if (!row) return { ok: false, error: "not_found" } as const;
    const proposed =
      row.proposed === null ? undefined : parseProposedResourceTemplate(row.proposed);
    // What the admin saw: the proposal of a drifted row, else the pinned definition.
    const shown = proposed?.hash ?? row.pinnedHash;
    if (shown !== input.hash) return { ok: false, error: "stale" } as const;
    const reviewed = { updatedAt: sql`now()` };
    let state: ConnectorResourceTemplateState;
    if (input.decision === "approve") {
      if (row.state === "approved") return { ok: false, error: "not_pending" } as const;
      state = "approved";
      await tx
        .update(connectorResourceTemplates)
        .set({
          state,
          proposed: null,
          ...(proposed ? { definition: proposed.definition, pinnedHash: proposed.hash } : {}),
          approvedBy: adminId,
          approvedAt: sql`now()`,
          ...reviewed,
        })
        .where(eq(connectorResourceTemplates.id, row.id));
    } else {
      if (row.state === "disabled" && proposed === undefined) {
        return { ok: false, error: "not_pending" } as const;
      }
      state = "disabled";
      // No longer approved: a server that later lists the old definition again does not turn it
      // back on (only a drifted approval returns by itself, resource-templates.ts).
      await tx
        .update(connectorResourceTemplates)
        .set({ state, approvedBy: null, approvedAt: null, ...reviewed })
        .where(eq(connectorResourceTemplates.id, row.id));
    }
    await recordAudit(tx, {
      action: "mcp.connector.resource_template_reviewed",
      target: {
        connectorId,
        name: connector.name,
        templateId: row.id,
        decision: input.decision === "approve" ? "approved" : "disabled",
        hash: input.hash,
      },
    });
    return { ok: true, state } as const;
  });
}

/** The approved template definitions of a connector (what agents may list, CR-2). */
export async function approvedTemplates(
  db: Db,
  connectorId: string,
): Promise<ConnectorResourceTemplateDefinition[]> {
  const rows = await db
    .select({ definition: connectorResourceTemplates.definition })
    .from(connectorResourceTemplates)
    .where(
      and(
        eq(connectorResourceTemplates.connectorId, connectorId),
        eq(connectorResourceTemplates.state, "approved"),
      ),
    )
    .orderBy(asc(connectorResourceTemplates.uriTemplate));
  return rows.flatMap((r) => {
    const d = parseResourceTemplateDefinition(r.definition);
    return d === undefined ? [] : [d];
  });
}

// ── Workspace: the opt-out (CR-3) ───────────────────────────────────────────────────────────────

export interface TeamResourcesView {
  readonly connectorId: string;
  readonly connectorName: string;
  /** The Site switch (CR-1): nothing is offered while it is off. */
  readonly siteEnabled: boolean;
  /** The Workspace's own switch (CR-3, on by default). */
  readonly enabled: boolean;
}

/** Every active connector the team enabled, with both resource switches (a Workspace admin's list). */
export async function teamResources(db: KaijuDb, teamId: string): Promise<TeamResourcesView[]> {
  return withTeam(db, teamId, (tx) =>
    tx
      .select({
        connectorId: connectors.id,
        connectorName: connectors.name,
        siteEnabled: connectors.resourcesEnabled,
        enabled: teamConnectors.resourcesEnabled,
      })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .where(
        and(
          eq(teamConnectors.teamId, teamId),
          eq(connectors.status, "active"),
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
          isNotNull(connectors.toolsHash),
        ),
      )
      .orderBy(asc(connectors.name)),
  );
}

/**
 * A Workspace admin turns a connector's resources off (or on again) for the team; audited on a
 * change. False when the team has not enabled the connector.
 */
export async function setTeamResourcesEnabled(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  enabled: boolean,
): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const [row] = await tx
      .select({ name: connectors.name, before: teamConnectors.resourcesEnabled })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .where(
        and(
          eq(teamConnectors.teamId, teamId),
          eq(teamConnectors.connectorId, connectorId),
          isNull(connectors.builtin),
        ),
      )
      .for("update", { of: teamConnectors });
    if (!row) return false;
    if (row.before !== enabled) {
      await tx
        .update(teamConnectors)
        .set({ resourcesEnabled: enabled })
        .where(and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId)));
      await recordAudit(tx, {
        action: "mcp.connector.resources_team_changed",
        teamId,
        target: { connectorId, name: row.name, enabled },
      });
    }
    return true;
  });
}
