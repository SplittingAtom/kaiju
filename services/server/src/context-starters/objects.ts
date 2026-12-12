import { withTeam, type AppCallReason } from "@kaiju/db";
import { toolInputSchema, type ContextStarterToolCall } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import type { AppCallDeps } from "../apps/call.js";
import type { MemberApp } from "../apps/catalog.js";
import { appBridgeDecision, checkAppTool, validateArguments } from "../apps/decide.js";
import { logger } from "../logger.js";
import type { ColumnMeta } from "./artifact-meta.js";
import { SAMPLE_CELL_MAX, SAMPLE_ROWS, SAMPLE_TEXT_BYTES, type Sample } from "./prompt.js";

/**
 * A connector object's describe and sample calls (KOBE-1001, spec smart-starters 7.3 "Sampling
 * and access"): the picker's declared calls, re-checked on the server exactly like an MCP App's
 * own `tools/call` (`apps/call.ts`), only stricter: the tool must be a pinned tool of the
 * connector, **read-only** (never a write, granted or not), offered to apps and in the
 * Workspace's exposure; the arguments a JSON object valid against the pinned schema; policy at
 * `app_bridge` allows it (deny rules apply, `ask` is a deny); the member's app-call rate holds.
 * Then the member's own credential is revealed inside the server and passed only to mcp-proxy.
 * One `mcp.context_starters_sample` audit row per decision; never the arguments, names or rows.
 */

export type ObjectCall = "describe" | "sample";

interface Who {
  readonly teamId: string;
  readonly userId: string;
}

async function audit(
  deps: Pick<AppCallDeps, "db">,
  who: Who,
  what: {
    readonly connectorId: string;
    readonly tool: string;
    readonly call: ObjectCall;
    readonly objectKind: "table" | "view" | "item";
    readonly credential?: "none" | "member" | "member_site" | "site";
  },
  reason: AppCallReason,
): Promise<void> {
  await withTeam(deps.db, who.teamId, (tx) =>
    recordAudit(tx, {
      action: "mcp.context_starters_sample",
      teamId: who.teamId,
      actor: { kind: "user", id: who.userId },
      target: {
        connectorId: what.connectorId,
        userId: who.userId,
        tool: what.tool,
        call: what.call,
        objectKind: what.objectKind,
        decision: reason === "allowed" ? "allowed" : "denied",
        reason,
        ...(what.credential === undefined ? {} : { credential: what.credential }),
      },
    }),
  );
}

/** The checks before any credential: the refusal reason, or the validated arguments. */
async function decide(
  deps: AppCallDeps,
  who: Who,
  app: MemberApp,
  call: ContextStarterToolCall,
  now: Date,
): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; reason: AppCallReason }> {
  const checked = checkAppTool(app.connector, call.tool);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  if (checked.tool.annotations.readOnlyHint !== true) return { ok: false, reason: "app_read_only" };
  const input = toolInputSchema.safeParse(call.arguments);
  if (!input.success) return { ok: false, reason: "invalid_arguments" };
  const valid = await validateArguments(deps.validator, checked.tool, input.data, who.userId);
  if (valid !== "valid") {
    return { ok: false, reason: valid === "busy" ? "validation_busy" : "invalid_arguments" };
  }
  const rules = await deps.rules.load(who.teamId, who.userId, now);
  const bridge = appBridgeDecision(app.connector.id, checked.tool, input.data, rules, now, false);
  if (!bridge.allowed) return { ok: false, reason: bridge.reason };
  if (!(await deps.limiter.allow(who.userId))) return { ok: false, reason: "rate_limited" };
  return { ok: true, args: input.data };
}

/** One checked, audited call; the tool's result, or undefined on any refusal or failure. */
export async function callObjectTool(
  deps: AppCallDeps,
  who: Who,
  app: MemberApp,
  call: ContextStarterToolCall,
  which: ObjectCall,
  objectKind: "table" | "view" | "item",
): Promise<Record<string, unknown> | undefined> {
  const now = deps.now?.() ?? new Date();
  const what = { connectorId: app.connector.id, tool: call.tool, call: which, objectKind };
  const decided = await decide(deps, who, app, call, now);
  if (!decided.ok) {
    if (deps.deniedAudits.take(`${who.userId}:cs:${decided.reason}`) === 0) {
      await audit(deps, who, what, decided.reason);
    }
    return undefined;
  }
  let credential: Parameters<AppCallDeps["caller"]["call"]>[0]["credential"];
  let used: "none" | "member" | "member_site" | "site" = "none";
  if (app.connector.authKind !== "none") {
    const revealed = await deps.mcp.revealForMember(who.teamId, who.userId, app.connector.id);
    if (!revealed.ok) {
      const reason =
        revealed.failure === "unavailable" ? "credential_unavailable" : "not_connected";
      await audit(deps, who, what, reason);
      return undefined;
    }
    credential = revealed.credential;
    used = revealed.source;
  }
  await audit(deps, who, { ...what, credential: used }, "allowed");
  const answer = await deps.caller.call({
    connectorId: app.connector.id,
    url: app.connector.url,
    tool: call.tool,
    arguments: decided.args,
    ...(credential === undefined ? {} : { credential }),
  });
  if (answer.ok) return answer.result;
  logger.info(
    { connectorId: app.connector.id, tool: call.tool, failure: answer.failure },
    "context starters sample failed upstream",
  );
  return undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The tool result's structured content, or the JSON of its first text part. */
function payloadOf(result: Record<string, unknown>): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const content = Array.isArray(result.content) ? result.content : [];
  for (const part of content) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
      try {
        return JSON.parse(part.text) as unknown;
      } catch {
        return part.text;
      }
    }
  }
  return undefined;
}

const cell = (v: unknown): string => {
  const text = typeof v === "string" ? v : v === null || v === undefined ? "" : JSON.stringify(v);
  return text.length > SAMPLE_CELL_MAX ? text.slice(0, SAMPLE_CELL_MAX) : text;
};

/** Columns from a describe result: `{columns: [{name, type}]}` or a bare array of them. */
export function columnsOf(result: Record<string, unknown>): {
  columns: ColumnMeta[];
  rowCount?: number;
} {
  const payload = payloadOf(result);
  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.columns)
      ? payload.columns
      : [];
  const columns = list.slice(0, 200).flatMap((c): ColumnMeta[] => {
    if (!isRecord(c)) return [];
    const name = c.name ?? c.column_name;
    const type = c.type ?? c.data_type ?? "";
    return typeof name === "string" && name !== ""
      ? [{ name: name.slice(0, 128), type: String(type).slice(0, 64) }]
      : [];
  });
  const count = isRecord(payload) ? (payload.rowCount ?? payload.row_count) : undefined;
  return typeof count === "number" && Number.isFinite(count)
    ? { columns, rowCount: count }
    : { columns };
}

/** The first 20 rows of a sample result (`{rows}` of objects or arrays), else its first 2 KB. */
export function sampleOf(result: Record<string, unknown>): Sample | undefined {
  const payload = payloadOf(result);
  const rows = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.rows)
      ? payload.rows
      : undefined;
  if (rows) {
    const out = rows.slice(0, SAMPLE_ROWS).map((r): string[] => {
      if (Array.isArray(r)) return r.slice(0, 50).map(cell);
      if (isRecord(r)) return Object.values(r).slice(0, 50).map(cell);
      return [cell(r)];
    });
    return out.length > 0 ? { kind: "rows", rows: out } : undefined;
  }
  if (typeof payload === "string" && payload !== "") {
    return { kind: "text", text: payload.slice(0, SAMPLE_TEXT_BYTES) };
  }
  return undefined;
}
