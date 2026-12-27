/** Site console: connector registry (`/v1/site/connectors`, site.connectors.manage; KOBE-100). */
import type { AppPlacement } from "../../../apps/app-cards";
import { canonicalJson, type ConnectorToolExposure } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/site/connectors";

export type ConnectorAuthKind = "none" | "api_key" | "oauth";
export type ConnectorStatus = "active" | "disabled";
/** KOBE-303: each member's own key, or one site-wide key for everyone (api_key connectors only). */
export type CredentialSource = "member" | "site";

export interface Connector {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly iconUrl: string | null;
  readonly authKind: ConnectorAuthKind;
  readonly credentialSource: CredentialSource;
  /** The site key's masked hint (last four characters at most); null when none is set. */
  readonly siteKeyHint: string | null;
  /** The server URL changed since the key was set: it is not used until re-entered. */
  readonly siteKeyStale: boolean;
  readonly status: ConnectorStatus;
  readonly toolCount: number;
  /** Tools disabled pending re-approval (KOBE-102). */
  readonly driftedCount: number;
  /** MCP Apps templates awaiting review (KOBE-434). */
  readonly templatesDriftedCount?: number;
  /** Every MCP Apps template of it (KOBE-531): the review sets where each opens. */
  readonly templatesCount?: number;
  /** Skills it ships (KOBE-1018), and those waiting for a Site admin's review. */
  readonly skillsCount?: number;
  readonly skillsWaitingCount?: number;
  /**
   * Its resource templates (KOBE-1119), and those waiting for a Site admin's review (KOBE-1122):
   * new ones and changes of approved ones. Absent from an older server.
   */
  readonly resourceTemplatesCount?: number;
  readonly resourceTemplatesWaitingCount?: number;
  /** Why the last periodic refresh was skipped (`auth_required`, `unreachable`, ...; KOBE-431). */
  readonly refreshSkipped: string | null;
  readonly refreshedAt: string | null;
  /** Why the last refresh did not check the connector's app templates (KOBE-433). */
  readonly templatesSkipped?: string | null;
  /**
   * The MCP protocol era (`modern` 2026-07-28, `legacy` 2025-era) and version its server was last
   * seen speaking (KOBE-1012); null before its first check, absent from an older server.
   */
  readonly protocolEra?: string | null;
  readonly protocolVersion?: string | null;
  /** Origins its MCP Apps may open without asking (KOBE-656); absent from an older server. */
  readonly linkOrigins?: readonly string[];
  /**
   * Its server may ask members for input during tool calls (KOBE-986, EL-2; on by default);
   * absent from an older server.
   */
  readonly elicitationEnabled?: boolean;
  /**
   * How its tools reach the model (KOBE-1067): `auto` (deferred above 15 tools), `direct` or
   * `deferred`; absent from an older server.
   */
  readonly toolExposure?: ConnectorToolExposure;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConnectorInput {
  readonly name: string;
  readonly url: string;
  readonly iconUrl: string | null;
  readonly authKind: ConnectorAuthKind;
  readonly credentialSource: CredentialSource;
}

export interface Removal {
  readonly soft: boolean;
  readonly teams: number;
  readonly message: string;
}

/** Same grammar as the server: lowercase letters and digits joined by one - or _. */
export const NAME_PATTERN = /^[a-z0-9]+([-_][a-z0-9]+)*$/;
export const AUTH_LABELS: Readonly<Record<ConnectorAuthKind, string>> = {
  none: "No authentication",
  api_key: "API key",
  oauth: "OAuth",
};

export const CREDENTIAL_LABELS: Readonly<Record<CredentialSource, string>> = {
  member: "Each member's own key",
  site: "Site-wide key",
};

export async function listConnectors(): Promise<ApiResult<readonly Connector[]>> {
  const res = await apiRequest<{ connectors: readonly Connector[] }>(BASE);
  return res.ok ? { ...res, data: res.data.connectors } : res;
}

async function one(
  res: Promise<ApiResult<{ connector: Connector }>>,
): Promise<ApiResult<Connector>> {
  const r = await res;
  return r.ok ? { ...r, data: r.data.connector } : r;
}

export const createConnector = (input: ConnectorInput) =>
  one(apiRequest(BASE, { method: "POST", json: input }));

export const updateConnector = (
  id: string,
  patch: Partial<ConnectorInput> & { status?: ConnectorStatus },
) => one(apiRequest(`${BASE}/${encodeURIComponent(id)}`, { method: "PATCH", json: patch }));

export const removeConnector = (id: string): Promise<ApiResult<Removal>> =>
  apiRequest(`${BASE}/${encodeURIComponent(id)}`, { method: "DELETE" });

/** What a Re-probe found (KOBE-430); `message` is the server's sentence for people. */
export type ReprobeOutcome =
  | { readonly status: "unchanged"; readonly message: string }
  | {
      readonly status: "drifted";
      readonly changed: number;
      readonly added: number;
      readonly removed: number;
      readonly message: string;
    }
  | { readonly status: "pinned"; readonly tools: number; readonly message: string };

export interface Reprobe {
  readonly connector: Connector;
  readonly refresh: ReprobeOutcome;
}

/** Probes the server now and applies drift (changed and new tools wait for approval). */
export const reprobeConnector = (id: string): Promise<ApiResult<Reprobe>> =>
  apiRequest(`${BASE}/${encodeURIComponent(id)}/refresh`, { method: "POST" });

export interface ToolDefinition {
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /** Risk hints (KOBE-434 review M4). */
  readonly annotations?: Record<string, unknown>;
  /** MCP Apps: the template it opens and who may see it (KOBE-433/435). */
  readonly ui?: { readonly resourceUri?: string; readonly visibility?: readonly string[] };
  /**
   * KOBE-1013: arguments each call also sends as HTTP headers (`x-mcp-header`): the dotted
   * argument and the full header name. Absent when none (and from an older server).
   */
  readonly headers?: readonly { readonly argument: string; readonly header: string }[];
}

/** Why a tool was left out of the pinned snapshot (KOBE-1013: invalid `x-mcp-header`). */
export type ExcludedReason =
  | "invalid_name"
  | "reserved_name"
  | "duplicate_name"
  | "unsupported_type"
  | "not_reachable"
  | "invalid_argument"
  | "too_many";

export interface ExcludedTool {
  readonly name: string;
  readonly reason: ExcludedReason;
  /** The argument the fault is on, as a dotted path. */
  readonly argument?: string;
}

const EXCLUDED_REASONS: Readonly<Record<ExcludedReason, (argument: string) => string>> = {
  invalid_name: (a) => `The header name declared for ${a} is not a valid HTTP header name.`,
  reserved_name: (a) =>
    `Its argument ${a} would be sent in a header Kaiju reserves for credentials, sessions or routing.`,
  duplicate_name: (a) => `Its argument ${a} uses a header name another argument already uses.`,
  unsupported_type: (a) =>
    `Its argument ${a} is sent as a header but is not a string, integer or boolean.`,
  not_reachable: (a) => `It declares a header at ${a}, where MCP does not allow one.`,
  invalid_argument: (a) => `The name of its argument ${a} is too long to send as a header.`,
  too_many: () => "It sends more than 16 arguments as headers.",
};

/** The admin-facing sentence for an excluded tool (an unknown reason gets a generic one). */
export function excludedReasonText(t: ExcludedTool): string {
  const text = EXCLUDED_REASONS[t.reason] as ((a: string) => string) | undefined;
  return text ? text(t.argument ?? "an argument") : "Its MCP header declarations are not valid.";
}

/** One tool of a connector; a drifted one carries the live definition awaiting approval. */
export interface ToolReview {
  readonly name: string;
  readonly status: "pinned" | "drifted";
  readonly change: "changed" | "added" | null;
  readonly approved?: ToolDefinition;
  readonly live?: ToolDefinition & { readonly sha256: string };
  /** KOBE-642: app write grants on it, in every team (absent from an older server). */
  readonly appGrants?: number;
}

/**
 * KOBE-642: how many app write grants approving this tool removes: all of them when its input
 * schema or annotations change (a description change keeps them).
 */
export function appGrantsRemovedBy(t: ToolReview): number {
  if (!t.approved || !t.live || (t.appGrants ?? 0) === 0) return 0;
  const same =
    canonicalJson(t.approved.inputSchema) === canonicalJson(t.live.inputSchema) &&
    canonicalJson(t.approved.annotations) === canonicalJson(t.live.annotations);
  return same ? 0 : (t.appGrants ?? 0);
}

/**
 * KOBE-936 ac-4: what differs between a changed tool's approved and live definitions, so the
 * review says why it waits (an annotation-only change is drift since KOBE-936). Empty for a new
 * tool.
 */
export function changedParts(t: ToolReview): string[] {
  const { approved, live } = t;
  if (!approved || !live) return [];
  const differs = (a: unknown, b: unknown) => canonicalJson(a ?? null) !== canonicalJson(b ?? null);
  const parts: [string, boolean][] = [
    ["description", approved.description !== live.description],
    ["input schema", differs(approved.inputSchema, live.inputSchema)],
    ["risk hints", differs(approved.annotations ?? {}, live.annotations ?? {})],
    ["app template", differs(approved.ui?.resourceUri, live.ui?.resourceUri)],
    ["visibility", differs(approved.ui?.visibility, live.ui?.visibility)],
    // KOBE-1013: a tool that starts sending arguments as headers waits for approval (D-3).
    ["arguments sent as headers", differs(approved.headers ?? [], live.headers ?? [])],
  ];
  return parts.filter(([, changed]) => changed).map(([part]) => part);
}

/** "Changed: description, input schema and risk hints". */
export function changedPartsText(parts: readonly string[]): string {
  const head = parts.slice(0, -1);
  const list = head.length === 0 ? parts.join("") : `${head.join(", ")} and ${parts.at(-1)}`;
  return `Changed: ${list}`;
}

export interface ConnectorTools {
  readonly tools: readonly ToolReview[];
  /** Tools the last check left out of the snapshot, with why (KOBE-1013). */
  readonly excluded: readonly ExcludedTool[];
}

/** Every tool of a connector and the tools left out (absent from an older server: none). */
export async function listConnectorToolsAndExcluded(
  id: string,
): Promise<ApiResult<ConnectorTools>> {
  const res = await apiRequest<{
    tools: readonly ToolReview[];
    excluded?: readonly ExcludedTool[];
  }>(`${BASE}/${encodeURIComponent(id)}/tools`);
  return res.ok
    ? { ...res, data: { tools: res.data.tools, excluded: res.data.excluded ?? [] } }
    : res;
}

export async function listConnectorTools(id: string): Promise<ApiResult<readonly ToolReview[]>> {
  const res = await listConnectorToolsAndExcluded(id);
  return res.ok ? { ...res, data: res.data.tools } : res;
}

/** Approve the reviewed live definitions; each tool names the hash that was shown. */
export const approveConnectorTools = (
  id: string,
  tools: readonly { readonly name: string; readonly sha256: string }[],
): Promise<ApiResult<{ approved: readonly string[]; appGrantsCleared?: number }>> =>
  apiRequest(`${BASE}/${encodeURIComponent(id)}/tools/approve`, {
    method: "POST",
    json: { tools },
  });

/** One version of an MCP Apps template (KOBE-434): never its bytes. */
export interface TemplateVersion {
  readonly sha256: string;
  readonly pinnedHash: string;
  readonly bytes: number;
  readonly mimeType: string;
  readonly meta: Record<string, unknown>;
}

export interface TemplateReview {
  readonly uri: string;
  readonly status: "pinned" | "drifted";
  readonly change: "changed" | "added" | "invalid" | null;
  readonly approved?: TemplateVersion;
  readonly live?: TemplateVersion;
  readonly invalid?: string;
  /** Where the app opens (KOBE-531); absent from an older server means `chat`. */
  readonly placement?: AppPlacement;
  /** KOBE-642: app write grants of this app, in every team; approving a change removes them. */
  readonly appGrants?: number;
}

export type { AppPlacement };

/** One version's bytes with the hashes and meta of the same read (KOBE-434 review M1). */
export interface TemplateSourceVersion extends TemplateVersion {
  readonly html: string;
}

/** A template's bytes as text, for the escaped diff; approve with `live.pinnedHash`. */
export interface TemplateSource {
  readonly uri: string;
  readonly approved?: TemplateSourceVersion;
  readonly live?: TemplateSourceVersion;
}

/**
 * The admin preview frame of one version (review M2): served by Kaiju as text/html with a
 * sandboxing header CSP (opaque origin, no network), like D25 artifacts; never `srcdoc`.
 */
export const templateFrameUrl = (
  id: string,
  uri: string,
  version: "live" | "approved",
  /** The bytes the admin's source read showed; the route answers 409 if they changed. */
  sha256: string,
) =>
  `${BASE}/${encodeURIComponent(id)}/templates/frame?uri=${encodeURIComponent(uri)}&version=${version}&sha256=${sha256}`;

export async function listConnectorTemplates(
  id: string,
): Promise<ApiResult<readonly TemplateReview[]>> {
  const res = await apiRequest<{ templates: readonly TemplateReview[] }>(
    `${BASE}/${encodeURIComponent(id)}/templates`,
  );
  return res.ok ? { ...res, data: res.data.templates } : res;
}

export async function getTemplateSource(
  id: string,
  uri: string,
): Promise<ApiResult<TemplateSource>> {
  const res = await apiRequest<{ source: TemplateSource }>(
    `${BASE}/${encodeURIComponent(id)}/templates/source?uri=${encodeURIComponent(uri)}`,
  );
  return res.ok ? { ...res, data: res.data.source } : res;
}

/** Approve the reviewed live templates; each names the pinned hash that was shown. */
export const approveConnectorTemplates = (
  id: string,
  templates: readonly { readonly uri: string; readonly pinnedHash: string }[],
): Promise<ApiResult<{ approved: readonly string[]; appGrantsCleared?: number }>> =>
  apiRequest(`${BASE}/${encodeURIComponent(id)}/templates/approve`, {
    method: "POST",
    json: { templates },
  });

/** Sets where one template's app opens (KOBE-531). */
export const setTemplatePlacement = (id: string, uri: string, placement: AppPlacement) =>
  apiRequest<{ uri: string; placement: AppPlacement }>(
    `${BASE}/${encodeURIComponent(id)}/templates/placement`,
    { method: "PUT", json: { uri, placement } },
  );

/** Replaces the origins its apps may open without asking (KOBE-656). */
export const setConnectorLinkOrigins = (id: string, origins: readonly string[]) =>
  apiRequest<{ origins: readonly string[] }>(`${BASE}/${encodeURIComponent(id)}/link-origins`, {
    method: "PUT",
    json: { origins },
  });

/** Lets its server ask members for input during tool calls, or not (KOBE-986, EL-2). */
export const setConnectorElicitation = (id: string, enabled: boolean) =>
  apiRequest<{ enabled: boolean }>(`${BASE}/${encodeURIComponent(id)}/elicitation`, {
    method: "PUT",
    json: { enabled },
  });

/** Sets how its tools reach the model (KOBE-1067): Automatic, Direct or Deferred. */
export const setConnectorToolExposure = (id: string, toolExposure: ConnectorToolExposure) =>
  apiRequest<{ toolExposure: ConnectorToolExposure }>(
    `${BASE}/${encodeURIComponent(id)}/tool-exposure`,
    { method: "PUT", json: { tool_exposure: toolExposure } },
  );

/** Sets or replaces the site-wide key (KOBE-303); the key never comes back, only a hint. */
export const setSiteKey = (id: string, apiKey: string) =>
  one(
    apiRequest(`${BASE}/${encodeURIComponent(id)}/site-key`, {
      method: "PUT",
      json: { api_key: apiKey },
    }),
  );

export const removeSiteKey = (id: string): Promise<ApiResult<unknown>> =>
  apiRequest(`${BASE}/${encodeURIComponent(id)}/site-key`, { method: "DELETE" });

/** One team that has the connector enabled (KOBE-641); the route never returns credentials. */
export interface ConnectorTeamUse {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly exposure: "read_only" | "all" | "custom";
  /** Tools a `custom` exposure ticks; 0 otherwise. */
  readonly enabledTools: number;
}

/** `GET /v1/site/connectors/:id/teams` (site.connectors.manage, read-only). */
export async function listConnectorTeams(
  id: string,
): Promise<ApiResult<readonly ConnectorTeamUse[]>> {
  const res = await apiRequest<{ teams: readonly ConnectorTeamUse[] }>(
    `${BASE}/${encodeURIComponent(id)}/teams`,
  );
  return res.ok ? { ...res, data: res.data.teams } : res;
}

/** KOBE-642: "2 app write grants will be removed". */
export const grantsWillGoText = (n: number): string =>
  `${n} app write grant${n === 1 ? "" : "s"} will be removed`;

/** KOBE-642: the approval toast's note about grants it removed, if any. */
export const grantsClearedText = (n: number | undefined): string =>
  n ? ` Removed ${n} app write grant${n === 1 ? "" : "s"}; team admins must grant again.` : "";
