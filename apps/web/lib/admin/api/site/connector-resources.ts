/**
 * Site console: a connector's resources (KOBE-1119 server, KOBE-1122 UI; spec
 * connector-resources §4.1; `/v1/site/connectors/{id}/resources`, site.connectors.manage). The
 * Site switch lets agents read the connector's resources (CR-1, off by default); its resource
 * templates are pinned by definition and approved or turned off by the hash the admin reviewed
 * (CR-2). Listed resources are counted, never pinned.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/site/connectors";
const enc = encodeURIComponent;

export interface ResourceTemplateDefinition {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/**
 * `pending`: new, offered to no agent until approved; `approved`: agents may list it;
 * `disabled`: turned off by a Site admin, or (with `proposed` and `approvedAt`) changed by its
 * server since it was approved.
 */
export type ResourceTemplateState = "pending" | "approved" | "disabled";

export interface ResourceTemplateReview {
  readonly id: string;
  readonly uriTemplate: string;
  readonly state: ResourceTemplateState;
  readonly definition: ResourceTemplateDefinition | null;
  /** What View diff compares: the pinned definition as text (server-built). */
  readonly definitionText: string | null;
  readonly hash: string;
  readonly proposed: {
    readonly definition: ResourceTemplateDefinition;
    readonly definitionText: string;
    readonly hash: string;
  } | null;
  readonly approvedAt: string | null;
  readonly listedAt: string;
}

export interface ConnectorResources {
  readonly enabled: boolean;
  /** Resources the last check listed (count only), or null before the first check. */
  readonly listed: number | null;
  /** Why the last check did not look at its resources, else null. */
  readonly skipped: string | null;
  readonly templates: readonly ResourceTemplateReview[];
}

export const getConnectorResources = (id: string): Promise<ApiResult<ConnectorResources>> =>
  apiRequest(`${BASE}/${enc(id)}/resources`);

export const setConnectorResources = (
  id: string,
  enabled: boolean,
): Promise<ApiResult<{ readonly enabled: boolean }>> =>
  apiRequest(`${BASE}/${enc(id)}/resources`, { method: "PUT", json: { enabled } });

/** Approve or turn off the definition shown (its hash); a changed one is refused as stale. */
export const reviewResourceTemplate = (
  id: string,
  review: {
    readonly templateId: string;
    readonly hash: string;
    readonly decision: "approve" | "disable";
  },
): Promise<ApiResult<{ readonly templateId: string; readonly state: ResourceTemplateState }>> =>
  apiRequest(`${BASE}/${enc(id)}/resource-templates/review`, {
    method: "POST",
    json: { template_id: review.templateId, hash: review.hash, decision: review.decision },
  });

/** Changed by its server since a Site admin approved it: waits for review, View diff applies. */
export const isChangedTemplate = (t: ResourceTemplateReview): boolean =>
  t.state === "disabled" && t.proposed !== null && t.approvedAt !== null;

/** Waits for a Site admin (the server's attention count uses the same rule). */
export const isWaitingTemplate = (t: ResourceTemplateReview): boolean =>
  t.state === "pending" || isChangedTemplate(t);

/** The definition a decision is about: a proposal when there is one, else the pinned one. */
export function shownDefinition(t: ResourceTemplateReview): {
  readonly definition: ResourceTemplateDefinition | null;
  readonly hash: string;
} {
  return t.proposed ?? { definition: t.definition, hash: t.hash };
}

/** "37 listed, 2 templates": what the last check saw, as in the connector's details. */
export function resourcesSeenText(r: ConnectorResources): string {
  if (r.listed === null && r.templates.length === 0) return "Not checked yet";
  if ((r.listed ?? 0) === 0 && r.templates.length === 0) return "No resources";
  const listed = r.listed ?? 0;
  const templates = r.templates.length;
  return `Offers resources (${listed} listed, ${templates} template${templates === 1 ? "" : "s"})`;
}
