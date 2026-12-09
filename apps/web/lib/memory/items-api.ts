/**
 * Semantic memory items over the shared API client (`/v1/memory/semantic/items`, KOBE-378;
 * contract KOBE-377 in `@kaiju/protocol` semantic-memory/items.ts). Responses arrive camelized;
 * request bodies use the routes' snake_case. Every call sends `X-Kaiju-Team` and keeps a refusal's
 * check results (`warnings`, `duplicates`, `policy_conflicts`, `current_version`, `capacity`) in
 * `error.details`, read with {@link checksOf}.
 */
import type {
  SemanticMemoryKind,
  SemanticMemoryScope,
  SemanticMemoryStatus,
} from "@kaiju/protocol";
import { apiRequest, type ApiError, type ApiResult } from "../api/client";

export type ItemScope = SemanticMemoryScope;
export type ItemKind = SemanticMemoryKind;
export type ItemStatus = SemanticMemoryStatus;

/**
 * The label on a Site memory wherever someone sees it outside the Site console (KOBE-670): who set
 * it, never which Workspace it came from (KOBE-403 provenance rules).
 */
export const SET_BY_SITE = "Set by the Site";

export interface MemoryItem {
  readonly id: string;
  readonly scope: ItemScope;
  readonly kind: ItemKind;
  readonly status: ItemStatus;
  readonly statement: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly policy: boolean;
  readonly asOf: string | null;
  readonly version: number;
  readonly updatedAt: string;
  /**
   * KOBE-386: an active item not changed or dated within the Site's stale threshold. A computed
   * flag the server may send on any item (optional in the contract), not a status: `status` stays
   * active, archived or superseded.
   */
  readonly stale?: boolean;
}

export interface MemoryItemList {
  readonly scope: ItemScope;
  readonly items: readonly MemoryItem[];
  readonly nextCursor: string | null;
  /** Active items and the cap; on the Site also active Policy (items and UTF-8 bytes). */
  readonly usage: {
    readonly count: number;
    readonly max: number;
    readonly policyCount?: number;
    readonly policyBytes?: number;
  };
}

/** Save over a warning: `lint` (instruction, personal data, links, near-duplicate), `policyConflict`. */
export interface Overrides {
  readonly lint?: true;
  readonly policyConflict?: true;
}

export interface NewItem {
  readonly scope: ItemScope;
  readonly kind: ItemKind;
  readonly statement: string;
  readonly tags: readonly string[];
  /** Site only: save as Policy (Site admins). */
  readonly policy?: boolean;
}

export interface ItemChange {
  readonly expectedVersion: number;
  readonly statement?: string;
  readonly kind?: ItemKind;
  readonly tags?: readonly string[];
  /** Site items only: make it Policy or ordinary (Site admins only; KOBE-380). */
  readonly policy?: boolean;
}

const enc = encodeURIComponent;
const BASE = "/v1/memory/semantic/items";

function overridesBody(o: Overrides | undefined): { overrides?: object } {
  if (o === undefined || (!o.lint && !o.policyConflict)) return {};
  return {
    overrides: {
      ...(o.lint ? { lint: true } : {}),
      ...(o.policyConflict ? { policy_conflict: true } : {}),
    },
  };
}

export interface ListQuery {
  readonly scope: ItemScope;
  readonly status: ItemStatus;
  readonly pinned?: boolean;
  readonly kind?: ItemKind | undefined;
  /** Site only: Policy items, or everything but Policy. */
  readonly policy?: boolean | undefined;
  /** KOBE-386: only stale items (true) or only fresh ones (false); see {@link MemoryItem.stale}. */
  readonly stale?: boolean | undefined;
  /** KOBE-667: only items whose current wording matches (words or close spelling), server-side. */
  readonly q?: string | undefined;
  readonly cursor?: string | null;
}

/** Longest search the API takes (`SEMANTIC_MEMORY_QUERY_MAX`). */
export const ITEM_QUERY_MAX = 200;

/** The API's largest page. */
export const ITEM_PAGE_SIZE = 100;

export function listPath(q: ListQuery): string {
  const params = new URLSearchParams({ scope: q.scope, status: q.status });
  if (q.pinned !== undefined) params.set("pinned", String(q.pinned));
  if (q.kind !== undefined) params.set("kind", q.kind);
  if (q.policy !== undefined) params.set("policy", String(q.policy));
  if (q.stale !== undefined) params.set("stale", String(q.stale));
  const search = q.q?.trim().slice(0, ITEM_QUERY_MAX);
  if (search) params.set("q", search);
  params.set("limit", String(ITEM_PAGE_SIZE));
  if (q.cursor) params.set("cursor", q.cursor);
  return `${BASE}?${params.toString()}`;
}

export interface MemoryItemsApi {
  /** One page, newest change first; `pinned` filters, `cursor` is the previous page's `nextCursor`. */
  list(query: ListQuery): Promise<ApiResult<MemoryItemList>>;
  get(scope: ItemScope, id: string): Promise<ApiResult<MemoryItem>>;
  /** A portable item needs `confirmPortable` (the person said yes to "Use in all my workspaces?"). */
  create(item: NewItem, overrides?: Overrides): Promise<ApiResult<MemoryItem>>;
  patch(
    item: MemoryItem,
    change: ItemChange,
    overrides?: Overrides,
  ): Promise<ApiResult<MemoryItem>>;
  archive(item: MemoryItem): Promise<ApiResult<MemoryItem>>;
  restore(item: MemoryItem, overrides?: Overrides): Promise<ApiResult<MemoryItem>>;
  /** Undo of an edit: a new version copying `version`. */
  revert(
    item: MemoryItem,
    version: number,
    expectedVersion: number,
    overrides?: Overrides,
  ): Promise<ApiResult<MemoryItem>>;
  pin(item: MemoryItem, pinned: boolean): Promise<ApiResult<MemoryItem>>;
}

/**
 * `teamId`: the active Workspace (sent as `X-Kaiju-Team`). The Site console sends the session's
 * active Workspace too when there is one (writes need the header then); undefined when none.
 */
export function createMemoryItemsApi(
  teamId: string | undefined,
  fetchFn?: typeof fetch,
): MemoryItemsApi {
  const at = (item: MemoryItem, action = "") =>
    `${BASE}/${enc(item.scope)}/${enc(item.id)}${action === "" ? "" : `/${action}`}`;
  const send = <T>(path: string, method: "GET" | "POST" | "PATCH", json?: unknown) =>
    apiRequest<T>(path, { method, json, teamId, fetchFn, errorDetails: true });
  return {
    list: (q) => send(listPath(q), "GET"),
    get: (scope, id) => send(`${BASE}/${enc(scope)}/${enc(id)}`, "GET"),
    create: (item, overrides) =>
      send(BASE, "POST", {
        scope: item.scope,
        kind: item.kind,
        statement: item.statement,
        tags: item.tags,
        ...(item.policy === true ? { policy: true } : {}),
        ...(item.scope === "portable" ? { confirm_portable: true } : {}),
        ...overridesBody(overrides),
      }),
    patch: (item, change, overrides) =>
      send(at(item), "PATCH", {
        expected_version: change.expectedVersion,
        ...(change.statement === undefined ? {} : { statement: change.statement }),
        ...(change.kind === undefined ? {} : { kind: change.kind }),
        ...(change.tags === undefined ? {} : { tags: change.tags }),
        ...(change.policy === undefined ? {} : { policy: change.policy }),
        ...overridesBody(overrides),
      }),
    archive: (item) => send(at(item, "archive"), "POST", { expected_version: item.version }),
    restore: (item, overrides) =>
      send(at(item, "restore"), "POST", {
        expected_version: item.version,
        ...overridesBody(overrides),
      }),
    revert: (item, version, expectedVersion, overrides) =>
      send(at(item, "revert"), "POST", {
        version,
        expected_version: expectedVersion,
        ...overridesBody(overrides),
      }),
    pin: (item, pinned) =>
      send(at(item, "pin"), "POST", { pinned, expected_version: item.version }),
  };
}

// ----------------------------------------------------------------------------- check results

export interface CheckIssue {
  readonly code: string;
  readonly message: string;
}

export interface Duplicate {
  readonly id: string;
  readonly similarity: number;
}

/** What a refused save says, for the editor to show inline. */
export interface CheckResults {
  readonly warnings: readonly CheckIssue[];
  readonly duplicates: readonly Duplicate[];
  readonly policyConflicts: readonly string[];
  readonly currentVersion: number | null;
  readonly capacity: { readonly count: number; readonly max: number } | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
const str = (v: unknown): v is string => typeof v === "string";
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The check results of a refusal; fields the body lacks (or holds malformed) are empty. */
export function checksOf(error: ApiError): CheckResults {
  const d = error.details ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
  const cap = d["capacity"];
  return {
    warnings: list(d["warnings"])
      .filter((w) => str(w["code"]) && str(w["message"]))
      .map((w) => ({ code: w["code"] as string, message: w["message"] as string })),
    duplicates: list(d["duplicates"])
      .filter((x) => str(x["id"]))
      .map((x) => ({
        id: x["id"] as string,
        similarity: num(x["similarity"]) ? x["similarity"] : 0,
      })),
    policyConflicts: list(d["policyConflicts"])
      .map((x) => x["id"])
      .filter(str),
    currentVersion: num(d["currentVersion"]) ? d["currentVersion"] : null,
    capacity:
      isRecord(cap) && num(cap["count"]) && num(cap["max"])
        ? { count: cap["count"], max: cap["max"] }
        : null,
  };
}

/** Workspace wording for the item refusals; the server's own sentence otherwise. */
export function describeItemError(error: ApiError): string {
  switch (error.code) {
    case "memory_disabled":
      return "Memories are turned off for this workspace.";
    case "memory_secret":
      return "This looks like a password, key or token. Memories never hold secrets: remove it and save again.";
    case "memory_version_conflict":
      return "This memory changed since you opened it. Reload to see the latest version.";
    case "memory_scope_full": {
      const cap = checksOf(error).capacity;
      return cap
        ? `This place is full (${cap.count} of ${cap.max} memories). Archive one first.`
        : "This place is full. Archive a memory first.";
    }
    case "memory_pin_limit":
      return "You already have the most pinned memories here. Unpin one first.";
    case "memory_item_inactive":
      return "This memory is archived or was replaced. Restore it first.";
    case "memory_item_not_found":
      return "This memory no longer exists.";
    case "memory_not_allowed":
      return "You can read this memory but not change it.";
    case "memory_policy_budget_full":
      return "Policy is full (25 items or 2 KiB of text). Remove a Policy item first.";
    case "memory_policy_not_pinnable":
      return "Policy is always given to agents, so it is never pinned. Unpin it first.";
    case "memory_import_stale":
      return "Some rows changed since the preview. Preview the file again; nothing was saved.";
    case "memory_import_too_large":
      return "The file is too large to import.";
    default:
      return error.message;
  }
}
