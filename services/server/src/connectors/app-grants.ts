import { z } from "zod";
import {
  and,
  appToolGrants,
  connectorUiResources,
  connectors,
  eq,
  inArray,
  isNull,
  parseToolsSnapshot,
  scanTeams,
  sql,
  teamConnectors,
  withTeam,
  LIVE_TEAM_STATES,
  VISIBLE_TEAM_STATES,
  type KaijuDb,
  type KaijuTx,
  type PinnedTool,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { logger } from "../logger.js";
import { appTitle, HEAD_SCAN_CHARS, templateTitle } from "../apps/app-title.js";
import { exposedToApps, needsAppGrant } from "../apps/decide.js";
import {
  approvedTemplateHashes,
  clearGrants,
  inputSchemaSha256,
  partitionGrants,
  templateKey,
  type GrantRow,
} from "../apps/grants.js";
import { appVisible } from "./visibility.js";

/**
 * Team admins' app write grants (KOBE-642, Team console → Connectors): list, grant, revoke, and the
 * site-side sweep that clears grants a re-approval or a refresh made void.
 */

/** An app (a pinned, approved template) of a connector, as the admin panel names it. */
export interface ConnectorAppView {
  readonly uri: string;
  readonly title: string;
}

export interface AppGrantView {
  readonly id: string;
  readonly template_uri: string;
  readonly tool: string;
  readonly granted_at: string;
}

/** A write tool's grant needs an explicit confirm unless it says it is not destructive. */
export const grantNeedsConfirm = (tool: PinnedTool): boolean =>
  tool.annotations.destructiveHint !== false;

/** The apps of these connectors: approved, pinned templates, titled as members see them. */
export async function connectorApps(
  tx: KaijuTx,
  rows: readonly { readonly id: string; readonly tools: readonly PinnedTool[] }[],
): Promise<Map<string, ConnectorAppView[]>> {
  if (rows.length === 0) return new Map();
  const templates = await tx
    .select({
      connectorId: connectorUiResources.connectorId,
      uri: connectorUiResources.uri,
      head: sql<string>`left(${connectorUiResources.html}, ${HEAD_SCAN_CHARS})`,
    })
    .from(connectorUiResources)
    .where(
      and(
        inArray(
          connectorUiResources.connectorId,
          rows.map((r) => r.id),
        ),
        eq(connectorUiResources.status, "pinned"),
        eq(connectorUiResources.approved, true),
      ),
    )
    .orderBy(connectorUiResources.uri);
  const tools = new Map(rows.map((r) => [r.id, r.tools]));
  const out = new Map<string, ConnectorAppView[]>();
  for (const t of templates) {
    const opener = tools
      .get(t.connectorId)
      ?.find((x) => x.status === "pinned" && x.ui?.resource_uri === t.uri);
    const fromTemplate = templateTitle(t.head);
    const title = opener ? appTitle(opener, fromTemplate) : (fromTemplate ?? t.uri);
    out.set(t.connectorId, [...(out.get(t.connectorId) ?? []), { uri: t.uri, title }]);
  }
  return out;
}

/** The team's grants that still match the pins, by connector (void ones are left to clear). */
export async function teamAppGrants(
  tx: KaijuTx,
  teamId: string,
  rows: readonly { readonly id: string; readonly tools: readonly PinnedTool[] }[],
): Promise<Map<string, AppGrantView[]>> {
  const grants = await tx.select().from(appToolGrants).where(eq(appToolGrants.teamId, teamId));
  if (grants.length === 0) return new Map();
  const templates = await approvedTemplateHashes(
    tx,
    rows.map((r) => r.id),
  );
  const { valid } = partitionGrants(grants, new Map(rows.map((r) => [r.id, r.tools])), templates);
  const out = new Map<string, AppGrantView[]>();
  for (const g of valid) {
    const view = {
      id: g.id,
      template_uri: g.templateUri,
      tool: g.toolName,
      granted_at: g.grantedAt.toISOString(),
    };
    out.set(g.connectorId, [...(out.get(g.connectorId) ?? []), view]);
  }
  return out;
}

export const grantBodySchema = z.strictObject({
  template_uri: z.string().min(1).max(2048),
  tool: z.string().min(1).max(128),
  /** Required for a destructive or unannotated tool: the admin saw the warning. */
  confirm: z.boolean().optional(),
});
export type GrantBody = z.infer<typeof grantBodySchema>;

export type GrantError =
  | "not_enabled"
  | "unknown_tool"
  | "read_only_tool"
  | "not_app_visible"
  | "not_exposed"
  | "unknown_app"
  | "confirm_required";

export type GrantOutcome =
  | { readonly ok: true; readonly grant: AppGrantView }
  | { readonly ok: false; readonly error: GrantError };

interface Loaded {
  readonly name: string;
  readonly exposure: "read_only" | "all" | "custom";
  readonly enabledTools: string[];
  readonly tools: PinnedTool[];
}

async function loadEnabled(
  tx: KaijuTx,
  teamId: string,
  connectorId: string,
): Promise<Loaded | undefined> {
  const [row] = await tx
    .select({
      name: connectors.name,
      snapshot: connectors.toolsSnapshot,
      exposure: teamConnectors.exposure,
      enabledTools: teamConnectors.enabledTools,
    })
    .from(teamConnectors)
    .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
    .where(
      and(
        eq(teamConnectors.teamId, teamId),
        eq(teamConnectors.connectorId, connectorId),
        isNull(connectors.deletedAt),
      ),
    )
    .for("update", { of: teamConnectors });
  return row
    ? {
        name: row.name,
        exposure: row.exposure,
        enabledTools: row.enabledTools,
        tools: parseToolsSnapshot(row.snapshot),
      }
    : undefined;
}

/** Why the tool cannot be granted to an app of this connector, or undefined. */
function toolRefusal(
  c: Loaded,
  tool: PinnedTool | undefined,
  confirm: boolean,
): GrantError | undefined {
  if (!tool || tool.status !== "pinned") return "unknown_tool";
  if (!needsAppGrant(tool)) return "read_only_tool";
  if (!appVisible(tool)) return "not_app_visible";
  // A grant never widens exposure (contract): read_only or an unticked custom tool refuses.
  if (!exposedToApps({ exposure: c.exposure, enabledTools: c.enabledTools }, tool)) {
    return "not_exposed";
  }
  return grantNeedsConfirm(tool) && !confirm ? "confirm_required" : undefined;
}

const viewOf = (g: GrantRow): AppGrantView => ({
  id: g.id,
  template_uri: g.templateUri,
  tool: g.toolName,
  granted_at: g.grantedAt.toISOString(),
});

/**
 * Grants one app one write tool (team.connectors.manage). Idempotent: a matching grant is kept;
 * a void one (the pins changed since) is replaced, and the audit row names it in `before`.
 */
export async function grantAppTool(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  body: GrantBody,
  adminId: string,
): Promise<GrantOutcome> {
  return withTeam(db, teamId, async (tx): Promise<GrantOutcome> => {
    const c = await loadEnabled(tx, teamId, connectorId);
    if (!c) return { ok: false, error: "not_enabled" };
    const tool = c.tools.find((t) => t.name === body.tool);
    const refusal = toolRefusal(c, tool, body.confirm === true);
    if (refusal || !tool) return { ok: false, error: refusal ?? "unknown_tool" };
    const template = (await approvedTemplateHashes(tx, [connectorId])).get(
      templateKey(connectorId, body.template_uri),
    );
    const [served] = await tx
      .select({ status: connectorUiResources.status })
      .from(connectorUiResources)
      .where(
        and(
          eq(connectorUiResources.connectorId, connectorId),
          eq(connectorUiResources.uri, body.template_uri),
        ),
      );
    if (template === undefined || served?.status !== "pinned") {
      return { ok: false, error: "unknown_app" };
    }
    const key = and(
      eq(appToolGrants.teamId, teamId),
      eq(appToolGrants.connectorId, connectorId),
      eq(appToolGrants.templateUri, body.template_uri),
      eq(appToolGrants.toolName, tool.name),
    );
    const [existing] = await tx.select().from(appToolGrants).where(key).for("update");
    const schemaHash = inputSchemaSha256(tool);
    if (existing) {
      const { valid } = partitionGrants(
        [existing],
        new Map([[connectorId, c.tools]]),
        new Map([[templateKey(connectorId, body.template_uri), template]]),
      );
      if (valid.length === 1) return { ok: true, grant: viewOf(existing) };
      await tx.delete(appToolGrants).where(eq(appToolGrants.id, existing.id));
    }
    const [created] = await tx
      .insert(appToolGrants)
      .values({
        teamId,
        connectorId,
        templateUri: body.template_uri,
        toolName: tool.name,
        inputSchemaSha256: schemaHash,
        annotations: tool.annotations,
        templatePinnedHash: template,
        grantedBy: adminId,
      })
      .returning();
    if (!created) throw new Error("app grant insert returned nothing");
    await recordAudit(tx, {
      action: "mcp.app_grant.granted",
      teamId,
      target: {
        grantId: created.id,
        connectorId,
        name: c.name,
        templateUri: created.templateUri,
        tool: created.toolName,
        annotations: tool.annotations,
        before: existing ? { grantId: existing.id } : null,
        after: { grantId: created.id },
      },
    });
    return { ok: true, grant: viewOf(created) };
  });
}

/** Takes a grant back; false when the team has no such grant on that connector. */
export async function revokeAppTool(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  grantId: string,
): Promise<boolean> {
  return withTeam(db, teamId, async (tx) => {
    const [gone] = await tx
      .delete(appToolGrants)
      .where(
        and(
          eq(appToolGrants.teamId, teamId),
          eq(appToolGrants.connectorId, connectorId),
          eq(appToolGrants.id, grantId),
        ),
      )
      .returning();
    if (!gone) return false;
    const [named] = await tx
      .select({ name: connectors.name })
      .from(connectors)
      .where(eq(connectors.id, connectorId));
    await recordAudit(tx, {
      action: "mcp.app_grant.revoked",
      teamId,
      target: {
        grantId: gone.id,
        connectorId,
        name: named?.name ?? "",
        templateUri: gone.templateUri,
        tool: gone.toolName,
        before: { grantId: gone.id },
        after: null,
      },
    });
    return true;
  });
}

/** The connector's pins as the sweep compares them (site-wide tables). */
async function pinsOf(
  db: KaijuDb,
  connectorId: string,
): Promise<{ tools: Map<string, PinnedTool[]>; templates: Map<string, string> }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ snapshot: connectors.toolsSnapshot })
      .from(connectors)
      .where(eq(connectors.id, connectorId));
    return {
      tools: new Map([[connectorId, row ? parseToolsSnapshot(row.snapshot) : []]]),
      templates: await approvedTemplateHashes(tx, [connectorId]),
    };
  });
}

/**
 * Clears every team's grants of the connector that no longer match its pins (after a tool
 * re-approval, a template approval or a refresh), each audited in its team. Returns how many.
 * Must not run inside a team transaction (`scanTeams`). The call path clears void grants too, so
 * a failed sweep never lets one through.
 */
export async function clearStaleAppGrants(db: KaijuDb, connectorId: string): Promise<number> {
  const pins = await pinsOf(db, connectorId);
  const cleared = await scanTeams(db, "app grant sweep", LIVE_TEAM_STATES, async (tx, team) => {
    const grants = await tx
      .select()
      .from(appToolGrants)
      .where(and(eq(appToolGrants.teamId, team.id), eq(appToolGrants.connectorId, connectorId)));
    const { stale } = partitionGrants(grants, pins.tools, pins.templates);
    await clearGrants(tx, team.id, stale);
    return stale.length > 0 ? stale.length : undefined;
  });
  return cleared.reduce((a, b) => a + b, 0);
}

/**
 * Clears every team's grants of the connector's templates `uris` (or all of its grants), each
 * audited in its team with `reason`, inside the caller's transaction and before the rows they
 * hang on go (security review MEDIUM: the FK cascade of migration 0279 stays the backstop, but
 * it writes no audit row). Visits every team with `scanTeams()` in a savepoint, so it runs only
 * outside a team transaction; callers skip it when nothing goes.
 */
export async function clearAppGrantsWith(
  tx: KaijuTx,
  connectorId: string,
  uris: readonly string[] | "all",
  reason: "template_removed" | "connector_url_changed",
): Promise<number> {
  if (uris !== "all" && uris.length === 0) return 0;
  // A savepoint of the caller's transaction: scanTeams() only needs `transaction()`.
  const cleared = await scanTeams(
    tx as unknown as KaijuDb,
    "app grant clear",
    LIVE_TEAM_STATES,
    async (teamTx, team) => {
      const grants = await teamTx
        .select()
        .from(appToolGrants)
        .where(
          and(
            eq(appToolGrants.teamId, team.id),
            eq(appToolGrants.connectorId, connectorId),
            ...(uris === "all" ? [] : [inArray(appToolGrants.templateUri, [...uris])]),
          ),
        );
      await clearGrants(
        teamTx,
        team.id,
        grants.map((grant) => ({ grant, reason })),
      );
      return grants.length > 0 ? grants.length : undefined;
    },
  );
  return cleared.reduce((a, b) => a + b, 0);
}

/** The team's grants of the connector, cleared with an audit row before it disables it. */
export async function clearTeamAppGrants(
  tx: KaijuTx,
  teamId: string,
  connectorId: string,
): Promise<void> {
  const grants = await tx
    .select()
    .from(appToolGrants)
    .where(and(eq(appToolGrants.teamId, teamId), eq(appToolGrants.connectorId, connectorId)));
  // Actor: the team admin disabling (the request's), not the system.
  await clearGrants(
    tx,
    teamId,
    grants.map((grant) => ({ grant, reason: "connector_disabled" as const })),
    "request",
  );
}

/**
 * {@link clearStaleAppGrants} after a change that may void grants: a failure is logged, never
 * thrown (the change itself is done, and the call path clears void grants anyway).
 */
export async function sweepAppGrants(db: KaijuDb, connectorId: string): Promise<number> {
  try {
    return await clearStaleAppGrants(db, connectorId);
  } catch (err) {
    logger.warn({ err, connectorId }, "app grant sweep failed");
    return 0;
  }
}

/** How many grants (every team) name each tool and each template of the connector. */
export interface AppGrantCounts {
  readonly tools: ReadonlyMap<string, number>;
  readonly templates: ReadonlyMap<string, number>;
}

export async function appGrantCounts(db: KaijuDb, connectorId: string): Promise<AppGrantCounts> {
  const perTeam = await scanTeams(db, "app grant counts", VISIBLE_TEAM_STATES, (tx, team) =>
    tx
      .select({ tool: appToolGrants.toolName, uri: appToolGrants.templateUri })
      .from(appToolGrants)
      .where(and(eq(appToolGrants.teamId, team.id), eq(appToolGrants.connectorId, connectorId))),
  );
  const tools = new Map<string, number>();
  const templates = new Map<string, number>();
  for (const g of perTeam.flat()) {
    tools.set(g.tool, (tools.get(g.tool) ?? 0) + 1);
    templates.set(g.uri, (templates.get(g.uri) ?? 0) + 1);
  }
  return { tools, templates };
}
