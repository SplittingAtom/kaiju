/**
 * Team console: connector enablement and exposure (`/v1/team/connectors`; read with team.read,
 * change with team.connectors.manage; KOBE-104 API, KOBE-105 UI). Off by default: no row = off.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/team/connectors";
const enc = encodeURIComponent;

export type Exposure = "read_only" | "all" | "custom";

/**
 * A tool's MCP Apps template review (KOBE-640): `approved` renders; `pending` waits for a site
 * admin's review (KOBE-434); `missing`: no template of that URI is pinned for the connector;
 * `unknown`: the site panel could not load the templates (web only).
 */
export type ToolAppReview = "approved" | "pending" | "missing" | "unknown";

/** The template a tool opens (`_meta.ui.resourceUri`, KOBE-433) and its review state. */
export interface ToolApp {
  readonly resourceUri: string;
  readonly review: ToolAppReview;
}

export interface TeamConnectorTool {
  /** The name Pi sees; what a custom tick list stores. */
  readonly piName: string;
  readonly name: string;
  readonly title: string | null;
  readonly readOnly: boolean;
  /** MCP default is open-world, so an unannotated tool is write + open-world. */
  readonly openWorld: boolean;
  /** `drifted` tools are never offered until a site admin re-approves them (KOBE-102). */
  readonly status: "pinned" | "drifted";
  /** The MCP Apps template it opens and its review (KOBE-640); null when none (or older server). */
  readonly app?: ToolApp | null;
  /** False for an app-only tool (ui.visibility without "model"): never offered to agents. */
  readonly modelVisible?: boolean;
  /** KOBE-642: apps may call it (`_meta.ui.visibility` includes "app"); absent on older servers. */
  readonly appVisible?: boolean;
  /** KOBE-642: its pinned MCP annotations (risk hints), for the app grant's warning. */
  readonly annotations?: ToolAnnotations;
}

export interface ToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/** KOBE-642: an app (a pinned template) of the connector. */
export interface ConnectorApp {
  readonly uri: string;
  readonly title: string;
}

/** KOBE-642: a team admin's grant letting one app call one write tool. */
export interface AppGrant {
  readonly id: string;
  readonly templateUri: string;
  readonly tool: string;
  readonly grantedAt: string;
}

export interface TeamConnector {
  readonly id: string;
  readonly name: string;
  readonly authKind: "oauth" | "api_key" | "none";
  /** `site`: the organization provides the key (KOBE-303); members add none. */
  readonly credentialSource: "member" | "site";
  /** `site` only: the organization's key is set and still bound to the URL (KOBE-449). */
  readonly siteKeyReady: boolean;
  /** The site admin's switch; a disabled connector cannot be enabled by a team. */
  readonly status: "active" | "disabled";
  readonly iconUrl: string | null;
  readonly enabled: boolean;
  readonly exposure: Exposure | null;
  readonly enabledTools: readonly string[];
  readonly tools: readonly TeamConnectorTool[];
  /** KOBE-642: absent on older servers. */
  readonly apps?: readonly ConnectorApp[];
  readonly appGrants?: readonly AppGrant[];
  /**
   * KOBE-934: the Workspace switch "Members may use their Site credential" (on by default; true
   * while not enabled). Off: a member needs a credential for this Workspace. Older servers omit it.
   */
  readonly memberSiteCredentials?: boolean;
  /**
   * KOBE-1019 (Skills over MCP): its approved skills, which come with it into the Workspace and
   * leave with it. Older servers omit it.
   */
  readonly skills?: number;
}

/** "3 skills" / "1 skill". */
export const skillCount = (n: number): string => `${n} ${n === 1 ? "skill" : "skills"}`;

/** The switch, treating an older server's missing field as the default (on). */
export const allowsSiteCredentials = (c: TeamConnector): boolean =>
  c.memberSiteCredentials !== false;

/** Whether the switch applies: an enabled connector in `member` mode that needs a credential. */
export const takesMemberCredentials = (c: TeamConnector): boolean =>
  c.credentialSource === "member" && (c.authKind === "api_key" || c.authKind === "oauth");

/** KOBE-934: `PUT /{id}/member-site-credentials` (team.connectors.manage); 404 when not enabled. */
export async function setMemberSiteCredentials(
  teamId: string,
  id: string,
  enabled: boolean,
): Promise<ApiResult<TeamConnector>> {
  const res = await apiRequest<{ connector: TeamConnector }>(
    `${BASE}/${enc(id)}/member-site-credentials`,
    { method: "PUT", json: { enabled }, teamId },
  );
  return res.ok ? { ...res, data: res.data.connector } : res;
}

export async function listTeamConnectors(
  teamId: string,
): Promise<ApiResult<readonly TeamConnector[]>> {
  const res = await apiRequest<{ connectors: readonly TeamConnector[] }>(BASE, { teamId });
  return res.ok ? { ...res, data: res.data.connectors } : res;
}

/** Enables the connector or changes its exposure; `enabledTools` only for `custom`. */
export async function setTeamConnector(
  teamId: string,
  id: string,
  exposure: Exposure,
  enabledTools: readonly string[],
): Promise<ApiResult<TeamConnector>> {
  const res = await apiRequest<{ connector: TeamConnector }>(`${BASE}/${enc(id)}`, {
    method: "PUT",
    json: exposure === "custom" ? { exposure, enabled_tools: enabledTools } : { exposure },
    teamId,
  });
  return res.ok ? { ...res, data: res.data.connector } : res;
}

export const disableTeamConnector = (teamId: string, id: string): Promise<ApiResult<unknown>> =>
  apiRequest(`${BASE}/${enc(id)}`, { method: "DELETE", teamId });

/** KOBE-642: lets one app of the connector call one write tool (`confirm` for a destructive one). */
export async function grantAppTool(
  teamId: string,
  connectorId: string,
  templateUri: string,
  tool: string,
  confirm: boolean,
): Promise<ApiResult<AppGrant>> {
  const res = await apiRequest<{ grant: AppGrant }>(`${BASE}/${enc(connectorId)}/app-grants`, {
    method: "PUT",
    json: { template_uri: templateUri, tool, ...(confirm ? { confirm: true } : {}) },
    teamId,
  });
  return res.ok ? { ...res, data: res.data.grant } : res;
}

export const revokeAppTool = (
  teamId: string,
  connectorId: string,
  grantId: string,
): Promise<ApiResult<unknown>> =>
  apiRequest(`${BASE}/${enc(connectorId)}/app-grants/${enc(grantId)}`, {
    method: "DELETE",
    teamId,
  });

/** A write grant needs a confirm unless the tool says it is not destructive (MCP's default). */
export const grantNeedsConfirm = (t: TeamConnectorTool): boolean =>
  t.annotations?.destructiveHint !== false;

export const EXPOSURE_LABELS: Readonly<Record<Exposure, string>> = {
  read_only: "Read-only tools",
  all: "All tools",
  custom: "Chosen tools",
};

/** The built-in Kaiju connector's levels for a team (KOBE-623, spec kobe-admin-mcp §6, KA5). */
export type KaijuLevel = "docs" | "read" | "read_write";
/** The site switch: `off` (no Kaiju connector), `docs` (default), `admin`. */
export type KaijuMode = "off" | "docs" | "admin";

export const KAIJU_LEVEL_LABELS: Readonly<Record<KaijuLevel, string>> = {
  docs: "Docs only",
  read: "Read",
  read_write: "Read and write",
};

export interface KaijuTeamConnector {
  readonly connectorId: string | null;
  /** `kaiju`, or `kaiju-builtin` when a registered connector took the name; null if never seeded. */
  readonly name: string | null;
  readonly mode: KaijuMode;
  readonly level: KaijuLevel;
  /** Pi names of the docs tools (on in every conversation while the site switch is not off). */
  readonly docsTools: readonly string[];
  readonly adminTools: readonly {
    readonly piName: string;
    readonly title: string;
    readonly scope: "team" | "site";
    readonly readOnly: boolean;
  }[];
}

/** `GET /v1/team/connectors/kaiju` (team.read). */
export async function getTeamKaiju(teamId: string): Promise<ApiResult<KaijuTeamConnector>> {
  const res = await apiRequest<{ kaiju: KaijuTeamConnector }>(`${BASE}/kaiju`, { teamId });
  return res.ok ? { ...res, data: res.data.kaiju } : res;
}

/** `PUT /v1/team/connectors/kaiju` (team.connectors.manage), with the level the admin saw. */
export async function setTeamKaijuLevel(
  teamId: string,
  level: KaijuLevel,
  expected: KaijuLevel,
): Promise<ApiResult<KaijuTeamConnector>> {
  const res = await apiRequest<{ kaiju: KaijuTeamConnector }>(`${BASE}/kaiju`, {
    method: "PUT",
    json: { level, expected_level: expected },
    teamId,
  });
  return res.ok ? { ...res, data: res.data.kaiju } : res;
}
