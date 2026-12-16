import { z } from "zod";
import {
  and,
  connectors,
  eq,
  isNull,
  paramHeaderName,
  parseExcludedTools,
  parseToolsSnapshot,
  scanParamHeaders,
  sql,
  type ExcludedTool,
  type KaijuDb,
  type PinnedTool,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { approveTools, approvedHash } from "./drift.js";

/**
 * Site-admin review and re-approval of drifted tools (KOBE-102, D27). The review shows the
 * approved definition next to the live one; approving names each tool with the SHA-256 of the
 * definition the admin saw, so a tool that changed again meanwhile is refused (`stale`).
 */
export const approveSchema = z.strictObject({
  tools: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(128),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .min(1)
    .max(500),
});
export type ApproveInput = z.infer<typeof approveSchema>;

export interface ToolDefinition {
  readonly title?: string | undefined;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /** Risk hints (readOnlyHint, destructiveHint, ...): exposure and policy depend on them. */
  readonly annotations: PinnedTool["annotations"];
  /** MCP Apps (KOBE-433/435): the template it opens and its visibility, when declared. */
  readonly ui?: { readonly resourceUri?: string; readonly visibility?: readonly string[] };
  /**
   * KOBE-1013: the arguments each call also sends as HTTP headers (`x-mcp-header`), as the
   * dotted argument path and the full header name; absent when there are none.
   */
  readonly headers?: readonly { readonly argument: string; readonly header: string }[];
}

export interface ToolReview {
  readonly name: string;
  readonly status: "pinned" | "drifted";
  /** `changed`: approved definition differs from the live one; `added`: new upstream. */
  readonly change: "changed" | "added" | null;
  /** The approved definition (absent for an added tool). */
  readonly approved?: ToolDefinition;
  /** The live definition awaiting approval, with the hash to send back when approving. */
  readonly live?: ToolDefinition & { readonly sha256: string };
}

function headersOf(inputSchema: unknown): Pick<ToolDefinition, "headers"> {
  const scan = scanParamHeaders(inputSchema);
  if (!scan.ok || scan.headers.length === 0) return {};
  return {
    headers: scan.headers.map((h) => ({
      argument: h.argument.join("."),
      header: paramHeaderName(h.name),
    })),
  };
}

const definition = (t: {
  title?: string | undefined;
  description: string;
  input_schema: Record<string, unknown>;
  annotations: PinnedTool["annotations"];
  ui?: PinnedTool["ui"];
}): ToolDefinition => ({
  ...(t.title === undefined ? {} : { title: t.title }),
  description: t.description,
  inputSchema: t.input_schema,
  annotations: t.annotations,
  ...(t.ui === undefined
    ? {}
    : {
        ui: {
          ...(t.ui.resource_uri === undefined ? {} : { resourceUri: t.ui.resource_uri }),
          ...(t.ui.visibility === undefined ? {} : { visibility: t.ui.visibility }),
        },
      }),
  ...headersOf(t.input_schema),
});

export function reviewOf(tool: PinnedTool): ToolReview {
  if (tool.status === "pinned") {
    return { name: tool.name, status: "pinned", change: null, approved: definition(tool) };
  }
  if (tool.proposed) {
    return {
      name: tool.name,
      status: "drifted",
      change: "changed",
      approved: definition(tool),
      live: { ...definition(tool.proposed), sha256: tool.proposed.sha256 },
    };
  }
  return {
    name: tool.name,
    status: "drifted",
    change: "added",
    live: { ...definition(tool), sha256: tool.sha256 },
  };
}

export interface ConnectorToolsReview {
  readonly tools: ToolReview[];
  /** Tools the last pin or refresh left out, with why (KOBE-1013). */
  readonly excluded: ExcludedTool[];
}

export async function reviewConnectorTools(
  db: KaijuDb,
  connectorId: string,
): Promise<ConnectorToolsReview | undefined> {
  const [row] = await db
    .select({ snapshot: connectors.toolsSnapshot, excluded: connectors.toolsExcluded })
    .from(connectors)
    .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)));
  if (!row) return undefined;
  return {
    tools: parseToolsSnapshot(row.snapshot).map(reviewOf),
    excluded: parseExcludedTools(row.excluded),
  };
}

export type ApprovalOutcome =
  | { readonly ok: true; readonly approved: string[] }
  | { readonly ok: false; readonly error: "not_found" }
  | { readonly ok: false; readonly error: "not_pending" | "stale"; readonly tool: string };

export async function approveConnectorTools(
  db: KaijuDb,
  connectorId: string,
  input: ApproveInput,
  /** The new `pinned_by` (`nextPinnedBy`, KOBE-431); undefined keeps it. */
  pinnedBy: string | undefined,
): Promise<ApprovalOutcome> {
  return db.transaction(async (tx): Promise<ApprovalOutcome> => {
    const [row] = await tx
      .select({ name: connectors.name, snapshot: connectors.toolsSnapshot })
      .from(connectors)
      .where(and(eq(connectors.id, connectorId), isNull(connectors.deletedAt)))
      .for("update");
    if (!row) return { ok: false, error: "not_found" };
    const result = approveTools(parseToolsSnapshot(row.snapshot), input.tools);
    if (!result.ok) return result;
    await tx
      .update(connectors)
      .set({
        toolsSnapshot: result.tools,
        toolsHash: approvedHash(result.tools),
        ...(pinnedBy === undefined ? {} : { pinnedBy }),
        updatedAt: sql`now()`,
      })
      .where(eq(connectors.id, connectorId));
    await recordAudit(tx, {
      action: "mcp.connector.reapproved",
      target: { connectorId, name: row.name, tools: result.approved },
    });
    return { ok: true, approved: result.approved };
  });
}
