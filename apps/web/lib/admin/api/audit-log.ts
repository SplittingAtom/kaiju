/**
 * The audit log viewer's reads (KOBE-972), for both views: the Site log (`/v1/site/audit`,
 * site.audit.read) and a Workspace's own view (`/v1/team/audit`, team.audit.read, sent with the
 * Workspace header). Pages newest first (`before`), the live tail's newer events (`after`, oldest
 * first), one event by id (a permalink) and an export of the filtered view.
 */
import { apiDownload, apiRequest, type ApiResult } from "../../api/client";
import {
  AUDIT_FILTER_KEYS,
  AUDIT_PAGE_SIZE,
  pickAuditEvent,
  renamedSegmentsOf,
  type AuditFilters,
  type SiteAuditEvent,
} from "./site/audit";

/** Which log: the Site's, or one Workspace's own (the Team filter does not apply there). */
export type AuditScope =
  { readonly kind: "site" } | { readonly kind: "team"; readonly teamId: string };

/**
 * An event as either view shows it. The Workspace view has no client details (`ip` and
 * `userAgent` are null there) and its `teamId` is always the Workspace.
 */
export type AuditLogEvent = SiteAuditEvent;

export interface AuditLogPage {
  readonly events: readonly AuditLogEvent[];
  readonly nextCursor: string | null;
  readonly renamedToolSegments?: Readonly<Record<string, string>>;
}

export type AuditCursor = { readonly before: string } | { readonly after: number } | null;

export type ExportFormat = "csv" | "jsonl";

const base = (scope: AuditScope) => (scope.kind === "site" ? "/v1/site/audit" : "/v1/team/audit");
const teamOf = (scope: AuditScope) => (scope.kind === "team" ? scope.teamId : undefined);

/** The filters that are set, in a fixed order; the Team filter only on the Site log. */
export function filterParams(scope: AuditScope, filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of AUDIT_FILTER_KEYS) {
    if (key === "teamId" && scope.kind === "team") continue;
    const value = filters[key];
    if (value) params.set(key, value);
  }
  return params;
}

function page(data: AuditLogPage): AuditLogPage {
  const renamed = renamedSegmentsOf(data.renamedToolSegments);
  return {
    events: data.events.map(pickAuditEvent),
    nextCursor: data.nextCursor ?? null,
    ...(renamed === undefined ? {} : { renamedToolSegments: renamed }),
  };
}

/** One page: newest first, or with `{ after }` the events newer than that `seq`, oldest first. */
export async function listAuditLog(
  scope: AuditScope,
  filters: AuditFilters,
  cursor: AuditCursor = null,
  limit = AUDIT_PAGE_SIZE,
): Promise<ApiResult<AuditLogPage>> {
  const params = new URLSearchParams({ limit: String(limit) });
  for (const [key, value] of filterParams(scope, filters)) params.set(key, value);
  if (cursor && "before" in cursor) params.set("before", cursor.before);
  if (cursor && "after" in cursor) params.set("after", String(cursor.after));
  const res = await apiRequest<AuditLogPage>(`${base(scope)}?${params.toString()}`, {
    teamId: teamOf(scope),
  });
  return res.ok ? { ...res, data: page(res.data) } : res;
}

/** One event by id, within the view (a permalink); 404 when the view has no such event. */
export async function getAuditLogEvent(
  scope: AuditScope,
  id: string,
): Promise<
  ApiResult<{
    readonly event: AuditLogEvent;
    readonly renamedToolSegments?: Readonly<Record<string, string>>;
  }>
> {
  const res = await apiRequest<{ event: AuditLogEvent; renamedToolSegments?: unknown }>(
    `${base(scope)}/events/${encodeURIComponent(id)}`,
    { teamId: teamOf(scope) },
  );
  if (!res.ok) return res;
  const renamed = renamedSegmentsOf(res.data.renamedToolSegments);
  return {
    ...res,
    data: {
      event: pickAuditEvent(res.data.event),
      ...(renamed === undefined ? {} : { renamedToolSegments: renamed }),
    },
  };
}

/**
 * The filtered view as a file (CSV, or NDJSON as `jsonl`), through the rate-limited export (six a
 * minute per admin): the whole range the filters select, not only the rows loaded.
 */
export function exportAuditLog(
  scope: AuditScope,
  filters: AuditFilters,
  format: ExportFormat,
): Promise<ApiResult<Uint8Array>> {
  const params = filterParams(scope, filters);
  params.set("format", format);
  return apiDownload(`${base(scope)}/export?${params.toString()}`, { teamId: teamOf(scope) });
}
