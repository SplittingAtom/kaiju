import {
  and,
  asc,
  connectorUiResources,
  connectors,
  eq,
  inArray,
  isNull,
  parseToolsSnapshot,
  teamConnectors,
  withTeam,
  type ConnectorExposureKind,
  type KaijuDb,
  type KaijuTx,
  type PinnedTool,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import {
  connectorApps,
  teamAppGrants,
  type AppGrantView,
  type ConnectorAppView,
  clearTeamAppGrants,
} from "./app-grants.js";
import { usableSiteKeyIds } from "./site-key.js";
import { riskAnnotations } from "../mcp/catalog.js";
import { appVisible, modelVisible } from "./visibility.js";
import { approvedSkillCounts, syncConnectorSkillsInTeam } from "./skill-sync/team.js";

/**
 * Team connector enablement (spec D27, KOBE-104). Connectors are off by default: no
 * `team_connectors` row = not enabled. A team admin enables a site connector with an
 * exposure (`read_only`: tools with readOnlyHint; `all`; `custom`: a tick list of Pi tool names).
 * The MCP proxy and the run offering read these rows (KOBE-106 enforces them at the proxy).
 */
export interface TeamConnectorToolView {
  readonly pi_name: string;
  readonly name: string;
  readonly title: string | null;
  readonly read_only: boolean;
  /** MCP default: a tool is open-world unless it says openWorldHint: false. */
  readonly open_world: boolean;
  readonly status: "pinned" | "drifted";
  /** The MCP Apps template the tool opens (`_meta.ui.resourceUri`, KOBE-433/640), else null. */
  readonly app: ToolAppView | null;
  /**
   * False for an app-only tool (`_meta.ui.visibility` without `"model"`, KOBE-435): never offered
   * to Pi under any exposure (`exposedTools`), so the panel marks it not offered.
   */
  readonly model_visible: boolean;
  /** KOBE-642: apps may call it (`_meta.ui.visibility` includes `"app"`, the default). */
  readonly app_visible: boolean;
  /** KOBE-642: its pinned MCP annotations, for the app write grant's warning. */
  readonly annotations: Omit<PinnedTool["annotations"], "title">;
}

/**
 * `approved`: pinned and approved by a site admin, so it renders; `pending`: changed or new upstream,
 * waiting for review (KOBE-434); `missing`: no template of that URI is pinned for the connector.
 */
export type ToolAppReview = "approved" | "pending" | "missing";

export interface ToolAppView {
  readonly resource_uri: string;
  readonly review: ToolAppReview;
}

/** A connector's templates by URI: whether each one is served (pinned and approved). */
export type TemplateStates = ReadonlyMap<string, ReadonlyMap<string, boolean>>;

/** The templates of these connectors, keyed by connector then URI (site-wide table, D27). */
export async function templateStates(
  tx: KaijuTx,
  connectorIds: readonly string[],
): Promise<TemplateStates> {
  if (connectorIds.length === 0) return new Map();
  const rows = await tx
    .select({
      connectorId: connectorUiResources.connectorId,
      uri: connectorUiResources.uri,
      status: connectorUiResources.status,
      approved: connectorUiResources.approved,
    })
    .from(connectorUiResources)
    .where(inArray(connectorUiResources.connectorId, [...connectorIds]));
  const out = new Map<string, Map<string, boolean>>();
  for (const r of rows) {
    const byUri = out.get(r.connectorId) ?? new Map<string, boolean>();
    byUri.set(r.uri, r.status === "pinned" && r.approved);
    out.set(r.connectorId, byUri);
  }
  return out;
}

/** The tool's template and its review state, or null when it declares none. */
export function toolApp(
  uri: string | undefined,
  templates: ReadonlyMap<string, boolean> | undefined,
): ToolAppView | null {
  if (uri === undefined) return null;
  const served = templates?.get(uri);
  return {
    resource_uri: uri,
    review: served === undefined ? "missing" : served ? "approved" : "pending",
  };
}

export interface TeamConnectorView {
  readonly id: string;
  readonly name: string;
  readonly auth_kind: "oauth" | "api_key" | "none";
  /** `site`: the organization provides the key (KOBE-303); members add none. */
  readonly credential_source: "member" | "site";
  /**
   * `site` only: the key is usable now (set, still bound to the URL; KOBE-449), the same check
   * the proxy and runs make. Never the key or its hint.
   */
  readonly site_key_ready: boolean;
  readonly status: "active" | "disabled";
  readonly icon_url: string | null;
  readonly enabled: boolean;
  readonly exposure: ConnectorExposureKind | null;
  readonly enabled_tools: readonly string[];
  /**
   * KOBE-934: members without a credential in this team may use their own Site credential (the
   * team admin's switch; true when not enabled, the default).
   */
  readonly member_site_credentials: boolean;
  readonly tools: readonly TeamConnectorToolView[];
  /** KOBE-642: the connector's apps (pinned, approved templates) a write tool can be granted to. */
  readonly apps: readonly ConnectorAppView[];
  /** KOBE-642: the team's app write grants on it that still match the pins. */
  readonly app_grants: readonly AppGrantView[];
  /**
   * KOBE-1019 (MS-2): its approved skills, which come with it into a Workspace that turns it on
   * and leave with it ("Also adds 3 skills from this connector").
   */
  readonly skills: number;
}

type Row = typeof connectors.$inferSelect;
type Enablement = Pick<typeof teamConnectors.$inferSelect, "exposure" | "enabledTools"> & {
  readonly memberSiteCredentials?: boolean;
};

const NONE: ReadonlySet<string> = new Set();

function view(
  row: Row,
  e: Enablement | undefined,
  siteKeys: ReadonlySet<string>,
  templates: TemplateStates,
  apps: {
    readonly apps: ReadonlyMap<string, ConnectorAppView[]>;
    readonly grants: ReadonlyMap<string, AppGrantView[]>;
  } = {
    apps: new Map(),
    grants: new Map(),
  },
  skills: ReadonlyMap<string, number> = new Map(),
): TeamConnectorView {
  return {
    id: row.id,
    name: row.name,
    auth_kind: row.authKind,
    credential_source: row.credentialSource,
    site_key_ready: siteKeys.has(row.id),
    status: row.status,
    icon_url: row.iconUrl,
    enabled: e !== undefined,
    exposure: e?.exposure ?? null,
    enabled_tools: e?.enabledTools ?? [],
    member_site_credentials: e?.memberSiteCredentials ?? true,
    tools: parseToolsSnapshot(row.toolsSnapshot).map((t) => ({
      pi_name: t.pi_name,
      name: t.name,
      title: t.title ?? t.annotations.title ?? null,
      read_only: t.annotations.readOnlyHint === true,
      open_world: t.annotations.openWorldHint !== false,
      status: t.status,
      app: toolApp(t.ui?.resource_uri, templates.get(row.id)),
      model_visible: modelVisible(t),
      app_visible: appVisible(t),
      annotations: riskAnnotations(t),
    })),
    apps: apps.apps.get(row.id) ?? [],
    app_grants: apps.grants.get(row.id) ?? [],
    skills: skills.get(row.id) ?? 0,
  };
}

/** Registered (not removed) connectors with this team's enablement. */
export async function listTeamConnectors(
  db: KaijuDb,
  teamId: string,
): Promise<TeamConnectorView[]> {
  return withTeam(db, teamId, async (tx) => {
    const [rows, enabled] = await Promise.all([
      tx
        .select()
        .from(connectors)
        // The built-in Kaiju connector (KOBE-619) has its own team level, not an enablement row.
        .where(and(isNull(connectors.deletedAt), isNull(connectors.builtin)))
        .orderBy(asc(connectors.name)),
      tx.select().from(teamConnectors).where(eq(teamConnectors.teamId, teamId)),
    ]);
    const byId = new Map(enabled.map((e) => [e.connectorId, e]));
    const siteKeys = await usableSiteKeyIds(
      tx,
      rows.filter((r) => r.credentialSource === "site").map((r) => r.id),
    );
    const templates = await templateStates(
      tx,
      rows.map((r) => r.id),
    );
    const withTools = rows
      .filter((r) => byId.has(r.id))
      .map((r) => ({ id: r.id, tools: parseToolsSnapshot(r.toolsSnapshot) }));
    const apps = {
      apps: await connectorApps(tx, withTools),
      grants: await teamAppGrants(tx, teamId, withTools),
    };
    const skills = await approvedSkillCounts(
      tx,
      rows.map((r) => r.id),
    );
    return rows.map((r) => view(r, byId.get(r.id), siteKeys, templates, apps, skills));
  });
}

/**
 * Active connectors as the gallery agent editor offers them (KOBE-494): gallery agents run in
 * every team, so site admins pick from every active site connector (each team's exposure still
 * applies at run time, and the frozen manifest is computed against the site floor).
 */
export async function listGalleryConnectors(db: KaijuDb): Promise<TeamConnectorView[]> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(connectors)
      .where(
        and(
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
          eq(connectors.status, "active"),
        ),
      )
      .orderBy(asc(connectors.name));
    const siteKeys = await usableSiteKeyIds(
      tx,
      rows.filter((r) => r.credentialSource === "site").map((r) => r.id),
    );
    const templates = await templateStates(
      tx,
      rows.map((r) => r.id),
    );
    return rows.map((r) => view(r, { exposure: "all", enabledTools: [] }, siteKeys, templates));
  });
}

export interface ExposureInput {
  readonly exposure: ConnectorExposureKind;
  readonly enabledTools: readonly string[];
  /**
   * KOBE-621: the team's exposure as the caller saw it (`off`: not enabled). Another one, checked
   * under the enablement's lock, is `changed_since_approval` and nothing changes.
   */
  readonly expectedExposure?: ConnectorExposureKind | "off" | undefined;
}

export type SetTeamConnectorResult =
  | { readonly ok: true; readonly connector: TeamConnectorView }
  | {
      readonly ok: false;
      readonly error:
        "not_found" | "connector_disabled" | "unknown_tool" | "changed_since_approval";
    };

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Enables the connector for the team or changes its exposure; audits only real changes. */
export async function setTeamConnector(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  input: ExposureInput,
  userId: string,
): Promise<SetTeamConnectorResult> {
  return withTeam(db, teamId, async (tx) => {
    // FOR SHARE: the site admin's soft delete / disable waits until this commits.
    const [row] = await tx
      .select()
      .from(connectors)
      .where(
        and(
          eq(connectors.id, connectorId),
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
        ),
      )
      .for("share");
    if (!row) return { ok: false, error: "not_found" } as const;
    if (row.status !== "active") return { ok: false, error: "connector_disabled" } as const;
    const pinned = new Set(
      parseToolsSnapshot(row.toolsSnapshot)
        .filter((t) => t.status === "pinned")
        .map((t) => t.pi_name),
    );
    const tools = input.exposure === "custom" ? [...new Set(input.enabledTools)].toSorted() : [];
    if (!tools.every((t) => pinned.has(t))) return { ok: false, error: "unknown_tool" } as const;
    const [before] = await tx
      .select()
      .from(teamConnectors)
      .where(and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId)))
      .for("update");
    const expected = input.expectedExposure;
    if (expected !== undefined && (before?.exposure ?? "off") !== expected) {
      return { ok: false, error: "changed_since_approval" } as const;
    }
    const next: Enablement = {
      exposure: input.exposure,
      enabledTools: tools,
      memberSiteCredentials: before?.memberSiteCredentials ?? true,
    };
    if (!before || before.exposure !== next.exposure || !same(before.enabledTools, tools)) {
      const insert = tx
        .insert(teamConnectors)
        .values({ teamId, connectorId, ...next, enabledBy: userId });
      const written =
        expected === "off"
          ? // Not enabled as approved: a concurrent enablement wins and this changes nothing.
            await insert.onConflictDoNothing().returning({ id: teamConnectors.connectorId })
          : await insert
              .onConflictDoUpdate({
                target: [teamConnectors.teamId, teamConnectors.connectorId],
                set: { exposure: next.exposure, enabledTools: next.enabledTools },
              })
              .returning({ id: teamConnectors.connectorId });
      if (written.length === 0) return { ok: false, error: "changed_since_approval" } as const;
      // MS-2 (KOBE-1019): the connector's approved skills come with it into the Workspace.
      if (!before) await syncConnectorSkillsInTeam(tx, teamId, connectorId, "connector_on");
      await recordAudit(tx, {
        action: "mcp.connector.team_changed",
        teamId,
        target: {
          connectorId,
          name: row.name,
          change: before ? "exposure_changed" : "enabled",
          exposure: next.exposure,
          tools,
        },
      });
    }
    const siteKeys = row.credentialSource === "site" ? await usableSiteKeyIds(tx, [row.id]) : NONE;
    return {
      ok: true,
      connector: view(
        row,
        next,
        siteKeys,
        await templateStates(tx, [row.id]),
        undefined,
        await approvedSkillCounts(tx, [row.id]),
      ),
    } as const;
  });
}

/**
 * KOBE-934: the team admin's switch "Members may use their Site credential" for an enabled
 * connector. Off: a member needs a credential in this team, with no fallback. Audited only when it
 * changes; `not_enabled` when the team has not enabled the connector.
 */
export async function setMemberSiteCredentials(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  enabled: boolean,
): Promise<TeamConnectorView | "not_enabled"> {
  return withTeam(db, teamId, async (tx) => {
    const key = and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId));
    const [before] = await tx.select().from(teamConnectors).where(key).for("update");
    const [row] = await tx
      .select()
      .from(connectors)
      .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
    if (!before || !row) return "not_enabled";
    if (before.memberSiteCredentials !== enabled) {
      await tx.update(teamConnectors).set({ memberSiteCredentials: enabled }).where(key);
      await recordAudit(tx, {
        action: "mcp.connector.team_changed",
        teamId,
        target: {
          connectorId,
          name: row.name,
          change: "member_site_credentials",
          memberSiteCredentials: enabled,
        },
      });
    }
    const siteKeys = row.credentialSource === "site" ? await usableSiteKeyIds(tx, [row.id]) : NONE;
    return view(
      row,
      { ...before, memberSiteCredentials: enabled },
      siteKeys,
      await templateStates(tx, [row.id]),
    );
  });
}

/** Disables the connector for the team; false when it was not enabled. */
export async function disableTeamConnector(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  /** KOBE-621: disable only while the team's exposure is still this one (approved before-state). */
  expectedExposure?: ConnectorExposureKind,
): Promise<boolean | "changed_since_approval"> {
  return withTeam(db, teamId, async (tx) => {
    const key = and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId));
    if (expectedExposure !== undefined) {
      const [current] = await tx
        .select({ exposure: teamConnectors.exposure })
        .from(teamConnectors)
        .where(key)
        .for("update");
      if (current === undefined) return false;
      if (current.exposure !== expectedExposure) return "changed_since_approval";
    }
    // KOBE-642: its app write grants go with it, each audited (the FK cascade is the backstop).
    await clearTeamAppGrants(tx, teamId, connectorId);
    const gone = await tx
      .delete(teamConnectors)
      .where(key)
      .returning({ id: teamConnectors.connectorId });
    if (gone.length === 0) return false;
    // MS-2 (KOBE-1019): its skills leave the Workspace with it (opt-outs stay).
    await syncConnectorSkillsInTeam(tx, teamId, connectorId, "connector_on");
    const [row] = await tx
      .select({ name: connectors.name })
      .from(connectors)
      .where(eq(connectors.id, connectorId));
    await recordAudit(tx, {
      action: "mcp.connector.team_changed",
      teamId,
      target: { connectorId, name: row?.name ?? "", change: "disabled" },
    });
    return true;
  });
}
