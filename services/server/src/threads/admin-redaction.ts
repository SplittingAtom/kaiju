import {
  CODEMODE_TOOL,
  KAIJU_ADMIN_RESULT_HIDDEN,
  parseMcpToolName,
  type KaijuEvent,
} from "@kaiju/protocol";
import { sql, type KaijuTx, type TeamRole } from "@kaiju/db";
import { siteRoleAllows, teamRoleAllows, type SiteRole } from "../authz/permissions.js";
import { kaijuBuiltinSegments } from "../kaiju-mcp/access.js";
import { isKaijuDocsToolName } from "../kaiju-mcp/docs/index.js";
import { kaijuToolByName } from "../kaiju-mcp/tools/index.js";

/**
 * Shared threads hide Kaiju admin results (KOBE-623, spec kobe-admin-mcp §8, decision KA6). A
 * teammate reading a thread shared with them sees that an admin tool ran, its input and its
 * approval card, but the tool's output is replaced by "Admin result hidden" unless they hold the
 * tool's own permission now (its console page's team or site permission). The thread's owner sees
 * everything. Enforced where the server serves a thread's tool output to a reader: the entry list,
 * the full-output route, the run event stream and a reader's fork.
 *
 * A Kaiju tool is recognised by the built-in connector's Pi server segment (`kaiju`, or
 * `kaiju-builtin` when the name was taken), or by the segment it had before the rename (KOBE-826,
 * `kaijuBuiltinSegments`); a name the catalog does not know (a tool of a newer or older release) is
 * hidden, the docs tools never are.
 *
 * KOBE-1076: a script's (`codemode`) result can carry the output of a tool it called, so it is
 * hidden when the script called a hidden tool (`message.nestedCalls`, written by Pi), or when that
 * record does not name every call. A script can also return a value an earlier one kept with
 * `store()`, and nothing records that it did. Pi hands a script the stores on its own branch, so
 * every script result below a store entry is hidden ({@link scriptsAfterStore}), whatever was
 * stored. The values a script stores for later scripts are never served.
 */

export { KAIJU_ADMIN_RESULT_HIDDEN };

export interface AdminResultGate {
  /** Whether this viewer must not see the output of `toolName` (a Pi tool name). */
  hides(toolName: string): boolean;
}

/** What decides a reader's gate: the built-in's segments and the reader's roles now. */
export interface AdminGateFacts {
  /** Pi server segments of the built-in connector (current or seed names, and pre-rename ones). */
  readonly segments: readonly string[];
  readonly teamRole: TeamRole | null;
  readonly siteRole: SiteRole;
}

/** The gate from its facts (pure). */
export function adminResultGate(facts: AdminGateFacts): AdminResultGate {
  return {
    hides(toolName) {
      const parsed = parseMcpToolName(toolName);
      if (!parsed || !facts.segments.includes(parsed.server_segment)) return false;
      const name = parsed.tool_segment;
      if (isKaijuDocsToolName(name)) return false;
      const tool = kaijuToolByName(name);
      if (tool === undefined) return true;
      return tool.scope === "team"
        ? !teamRoleAllows(facts.teamRole, tool.permission)
        : !siteRoleAllows(facts.siteRole, tool.permission);
    },
  };
}

/**
 * The gate for `viewer` reading a thread owned by `ownerUserId`; undefined for the owner (nothing
 * is hidden). Reads inside the viewer's team transaction (the team role is a team table).
 */
export async function loadAdminResultGate(
  tx: Pick<KaijuTx, "execute">,
  viewer: { readonly teamId: string; readonly userId: string },
  ownerUserId: string,
): Promise<AdminResultGate | undefined> {
  if (viewer.userId === ownerUserId) return undefined;
  const segments = await kaijuBuiltinSegments(tx);
  const res = await tx.execute<{ team_role: TeamRole | null; site_role: SiteRole }>(sql`
    SELECT (SELECT m.role FROM public.team_members m
             WHERE m.team_id = ${viewer.teamId} AND m.user_id = ${viewer.userId}) AS team_role,
           (SELECT r.role FROM public.site_roles r WHERE r.user_id = ${viewer.userId}) AS site_role`);
  const row = res.rows[0];
  return adminResultGate({
    segments,
    teamRole: row?.team_role ?? null,
    siteRole: row?.site_role ?? null,
  });
}

const record = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** Pi names every call of a script up to this many (`NESTED_CALL_LIMITS.maxCalls`), then drops. */
const NESTED_CALLS_NAMED = 256;
/** The Pi custom entry holding what scripts `store()`. */
const CODEMODE_STORE = "codemode-store";

/** Whether a stored entry is a script's result (the only results `load()` can reach). */
function isScriptResult(payload: unknown): boolean {
  const message = record(record(payload)?.message);
  return message?.role === "toolResult" && message.toolName === CODEMODE_TOOL;
}

/** Whether an entry may hold what a script stored; an offloaded custom entry says nothing, so yes. */
export function mayHoldStore(entry: {
  readonly type: string;
  readonly payload: unknown;
  readonly blobRef: string | null;
}): boolean {
  if (entry.type !== "custom") return false;
  return entry.blobRef !== null || record(entry.payload)?.customType === CODEMODE_STORE;
}

/**
 * Of `entryIds`, the entries with a store entry above them on their branch ({@link mayHoldStore}),
 * and those this thread does not have: nothing says what came before them. One pass over the
 * thread's ids in append order (a parent is always stored before its children); payloads are read
 * for custom entries only. Not a recursive query: a bad plan made one take seconds on a long thread.
 */
export async function entriesAfterStore(
  tx: Pick<KaijuTx, "execute">,
  teamId: string,
  threadId: string,
  entryIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (entryIds.length === 0) return new Set();
  const res = await tx.execute<{ entry_id: string; parent_id: string | null; store: boolean }>(sql`
    SELECT entry_id, parent_id,
           CASE WHEN type <> 'custom' THEN false
                ELSE blob_ref IS NOT NULL OR (payload ->> 'customType') IS NOT DISTINCT FROM ${CODEMODE_STORE}
           END AS store
      FROM thread_entries
     WHERE team_id = ${teamId} AND thread_id = ${threadId}
     ORDER BY seq`);
  /** Per entry: a store is above it / it is one or one is above it. */
  const above = new Map<string, boolean>();
  const upTo = new Map<string, boolean>();
  for (const row of res.rows) {
    const after = row.parent_id !== null && (upTo.get(row.parent_id) ?? true);
    above.set(row.entry_id, after);
    upTo.set(row.entry_id, after || row.store);
  }
  return new Set(entryIds.filter((id) => above.get(id) ?? true));
}

/** The script results among `entries` that a reader must not see because of a store above them. */
export function scriptsAfterStore(
  tx: Pick<KaijuTx, "execute">,
  teamId: string,
  threadId: string,
  entries: readonly { readonly entry_id: string; readonly payload?: unknown }[],
): Promise<ReadonlySet<string>> {
  const scripts = entries.filter((e) => isScriptResult(e.payload)).map((e) => e.entry_id);
  return entriesAfterStore(tx, teamId, threadId, scripts);
}

/** The entries a page of run events carries (`entry.committed`), for {@link scriptsAfterStore}. */
export function committedEntries(events: readonly KaijuEvent[]) {
  return events.flatMap((e) => (e.type === "entry.committed" ? [e.payload] : []));
}

/**
 * Whether this viewer must not see a stored tool result. `afterStore`: a store entry is above it
 * on its branch ({@link entriesAfterStore}). Pi writes `nestedCalls` for every result
 * whose tool called another, so an absent record means no calls; one that is malformed or may have
 * dropped names hides the result.
 */
export function hidesToolResult(
  gate: AdminResultGate,
  toolName: string,
  nestedCalls: unknown,
  afterStore: boolean,
): boolean {
  if (gate.hides(toolName)) return true;
  if (afterStore && toolName === CODEMODE_TOOL) return true;
  if (nestedCalls === undefined || nestedCalls === null) return false;
  const calls = record(nestedCalls)?.calls;
  if (!Array.isArray(calls)) return true;
  if (calls.length >= NESTED_CALLS_NAMED && record(nestedCalls)?.complete !== true) return true;
  return calls.some((c) => {
    const name = record(c)?.name;
    return typeof name !== "string" || gate.hides(name);
  });
}

/** The nested calls without their error texts (a hidden tool's error is its output too). */
function nestedWithoutErrors(nestedCalls: unknown): Record<string, unknown> | undefined {
  const nested = record(nestedCalls);
  if (!nested || !Array.isArray(nested.calls)) return undefined;
  const calls = nested.calls.flatMap((c) => {
    const call = record(c);
    if (!call) return [];
    const { error: _error, ...rest } = call;
    return [rest];
  });
  return { ...nested, calls };
}

/**
 * A stored Pi entry payload with a hidden tool result replaced (content and details), or
 * undefined when nothing is hidden from this viewer. `afterStore` as in {@link hidesToolResult}.
 */
export function redactEntryPayload(
  payload: unknown,
  gate: AdminResultGate | undefined,
  afterStore: boolean,
): Record<string, unknown> | undefined {
  if (gate === undefined) return undefined;
  const entry = record(payload);
  if (entry?.type === "custom" && entry.customType === CODEMODE_STORE) {
    const { data: _data, ...rest } = entry;
    return rest;
  }
  const message = record(entry?.message);
  if (!entry || message?.role !== "toolResult") return undefined;
  const toolName = typeof message.toolName === "string" ? message.toolName : "";
  if (!hidesToolResult(gate, toolName, message.nestedCalls, afterStore)) return undefined;
  const { details: _details, nestedCalls, ...rest } = message;
  const nested = nestedWithoutErrors(nestedCalls);
  return {
    ...entry,
    message: {
      ...rest,
      ...(nested === undefined ? {} : { nestedCalls: nested }),
      content: [{ type: "text", text: KAIJU_ADMIN_RESULT_HIDDEN }],
    },
  };
}

/** A thread entry as served, with its tool output hidden from this viewer where it must be. */
export function redactEntry<
  E extends { readonly entry_id: string; readonly payload: Record<string, unknown> },
>(entry: E, gate: AdminResultGate | undefined, afterStore: ReadonlySet<string>): E {
  const payload = redactEntryPayload(entry.payload, gate, afterStore.has(entry.entry_id));
  if (payload === undefined) return entry;
  const { payload_truncated: _cut, ...rest } = entry as E & { payload_truncated?: true };
  return { ...rest, payload, admin_result_hidden: true } as unknown as E;
}

/**
 * A run event as a reader may see it: a hidden Kaiju admin `tool.result` carries no output, and an
 * `entry.committed` carrying the stored tool result entry (≤ 64 KB) carries it redacted.
 */
export function redactEvent(
  event: KaijuEvent,
  gate: AdminResultGate | undefined,
  afterStore: ReadonlySet<string>,
): KaijuEvent {
  if (gate === undefined) return event;
  if (event.type === "entry.committed") {
    const payload = event.payload.payload;
    const redacted =
      payload === undefined
        ? undefined
        : redactEntryPayload(payload, gate, afterStore.has(event.payload.entry_id));
    return redacted === undefined
      ? event
      : ({ ...event, payload: { ...event.payload, payload: redacted } } as KaijuEvent);
  }
  if (event.type !== "tool.result") return event;
  if (event.payload.tool === CODEMODE_TOOL) {
    // The event does not say what the script called: its stored entry, which does, brings the
    // output (or its replacement) right after.
    const { blob_ref: _ref, app: _app, ...payload } = event.payload;
    return { ...event, payload: { ...payload, preview: "", truncated: true } };
  }
  if (!gate.hides(event.payload.tool)) return event;
  const { blob_ref: _ref, app: _app, ...payload } = event.payload;
  return {
    ...event,
    payload: { ...payload, preview: KAIJU_ADMIN_RESULT_HIDDEN, truncated: false },
  };
}
