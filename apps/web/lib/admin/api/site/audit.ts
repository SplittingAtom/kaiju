/**
 * Site console: the site-wide audit log (`/v1/site/audit`, site.audit.read; KOBE-15, KOBE-17).
 * Read-only: the list (newest first, keyset paged by `seq`, filtered by the server) and the
 * full-chain integrity check. Responses arrive camelized.
 */
import type { ViaAgent } from "../audit-via";
import { apiRequest, type ApiResult } from "../../../api/client";

/**
 * The event categories the server filters on: the first segment of every action in
 * `AUDIT_EVENTS` (packages/db/src/audit/events/*.ts). `audit-categories.test.ts` reads those files
 * and fails when this list drifts from it (the web app can't import @kaiju/db).
 */
export const AUDIT_CATEGORIES = [
  "agent",
  "agent_question",
  "approval",
  "audit",
  "auth",
  "egress",
  "git",
  "governance",
  "identity",
  "mcp",
  "memory",
  "models",
  "platform",
  "policy",
  "project",
  "quick_setup",
  "registry",
  "retention",
  "run",
  "sandbox",
  "schedule",
  "site",
  "skill",
  "team",
  "thread",
  "thread_folder",
  "workspace",
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/** An action name as the server records it: `sandbox.runtime_tampered`. */
export const AUDIT_ACTION_PATTERN = /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/;

export interface SiteAuditEvent {
  readonly id: string;
  readonly seq: number;
  readonly at: string;
  /** Null for site-level events. */
  readonly teamId: string | null;
  readonly actor: {
    readonly kind: "user" | "agent" | "system";
    readonly id: string | null;
    readonly name: string | null;
    readonly email: string | null;
  };
  readonly action: string;
  /** The event's allowlisted fields (strict per action on the server); shown as plain text. */
  readonly target: Record<string, unknown>;
  /** Null once erased (after the site's retention period) or when the request had none. */
  readonly ip: string | null;
  readonly userAgent: string | null;
  /** Done through a Kaiju MCP admin tool (KOBE-623): thread, run, tool call. */
  readonly viaAgent?: ViaAgent;
}

export interface SiteAuditPage {
  readonly events: readonly SiteAuditEvent[];
  readonly nextCursor: string | null;
  /**
   * The built-in connectors' Pi server segments before the rename → since (KOBE-826); events keep
   * the tool names they were recorded with. Absent from a server of the release before it.
   */
  readonly renamedToolSegments?: Readonly<Record<string, string>>;
}

/** Server-side filters; all optional. Times are ISO date-times. */
export interface AuditFilters {
  readonly action?: string;
  readonly category?: AuditCategory;
  readonly actorId?: string;
  readonly teamId?: string;
  readonly since?: string;
  readonly until?: string;
  /** Free text the server matches against the action and the target's values (KOBE-972). */
  readonly q?: string;
}

export const AUDIT_PAGE_SIZE = 50;

/** The longest search the server takes (`q`). */
export const AUDIT_SEARCH_MAX = 200;

export const AUDIT_FILTER_KEYS = [
  "action",
  "category",
  "actorId",
  "teamId",
  "since",
  "until",
  "q",
] as const;
const FILTER_KEYS = AUDIT_FILTER_KEYS;

/** `?limit=50&action=…&before=…`: only the filters that are set, in a fixed order. */
export function auditQuery(filters: AuditFilters, before?: string | null, limit = AUDIT_PAGE_SIZE) {
  const params = new URLSearchParams({ limit: String(limit) });
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value) params.set(key, value);
  }
  if (before) params.set("before", before);
  return `?${params.toString()}`;
}

/** Keeps only the fields the page shows, so nothing else the server might add is rendered. */
export function pickAuditEvent(e: SiteAuditEvent): SiteAuditEvent {
  return {
    id: e.id,
    seq: e.seq,
    at: e.at,
    teamId: e.teamId ?? null,
    actor: {
      kind: e.actor.kind,
      id: e.actor.id ?? null,
      name: e.actor.name ?? null,
      email: e.actor.email ?? null,
    },
    action: e.action,
    target: e.target && typeof e.target === "object" ? e.target : {},
    ip: e.ip ?? null,
    userAgent: e.userAgent ?? null,
    ...(viaAgentOf(e.viaAgent) ?? {}),
  };
}

/** The server's via-agent view, kept only when it is well formed (strings and a boolean). */
function viaAgentOf(v: unknown): { viaAgent: ViaAgent } | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const { threadId, runId, toolCallId, threadOpen } = v as Record<string, unknown>;
  if (typeof threadId !== "string" || typeof runId !== "string") return undefined;
  if (typeof toolCallId !== "string" || typeof threadOpen !== "boolean") return undefined;
  return { viaAgent: { threadId, runId, toolCallId, threadOpen } };
}

export async function listSiteAudit(
  filters: AuditFilters = {},
  before?: string | null,
  limit = AUDIT_PAGE_SIZE,
): Promise<ApiResult<SiteAuditPage>> {
  const res = await apiRequest<SiteAuditPage>(
    `/v1/site/audit${auditQuery(filters, before, limit)}`,
  );
  if (!res.ok) return res;
  const renamed = renamedSegmentsOf(res.data.renamedToolSegments);
  return {
    ...res,
    data: {
      events: res.data.events.map(pickAuditEvent),
      nextCursor: res.data.nextCursor,
      ...(renamed === undefined ? {} : { renamedToolSegments: renamed }),
    },
  };
}

/** The server's pre-rename segment map (KOBE-826), kept only with plain segment strings. */
export function renamedSegmentsOf(v: unknown): Readonly<Record<string, string>> | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const segment = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
  return Object.fromEntries(
    Object.entries(v).filter(
      (e): e is [string, string] =>
        segment.test(e[0]) && typeof e[1] === "string" && segment.test(e[1]),
    ),
  );
}

/** Why a chain check failed (packages/db/src/audit/verify.ts). */
export type AuditChainProblem =
  "gap" | "prev_hash_mismatch" | "hash_mismatch" | "pii_mismatch" | "seal_mismatch" | "extra_seal";

export interface AuditIntegrity {
  readonly ok: boolean;
  readonly checked: number;
  readonly head: { readonly seq: number; readonly hash: string } | null;
  readonly problem?: { readonly seq: number; readonly kind: AuditChainProblem };
  /** The head attested by the server (HMAC under a key outside the database). */
  readonly anchor: {
    readonly seq: number;
    readonly hash: string;
    readonly at: string;
    readonly mac: string;
  } | null;
}

/** Recomputes the whole chain (3 per minute per admin: the server answers 429 beyond that). */
export function checkAuditIntegrity(): Promise<ApiResult<AuditIntegrity>> {
  return apiRequest("/v1/site/audit/integrity");
}
