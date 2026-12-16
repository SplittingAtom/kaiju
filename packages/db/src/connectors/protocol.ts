import { z } from "zod";

/**
 * The MCP protocol a connector's server was last seen speaking (KOBE-1012, MCP-1b), recorded by
 * the pinning probe and the refresh next to the pinned snapshot: the era (`modern` = 2026-07-28,
 * per-request `_meta`, no session; `legacy` = the 2025-era `initialize` handshake), the negotiated
 * version, and for the modern era the server's `server/discover` result (capped), which lets a
 * call skip the discovery request. Calls and MCP App calls start from it; a mismatch at call time
 * makes the call negotiate afresh and asks the server for a re-probe.
 */
export const PROTOCOL_ERAS = ["modern", "legacy"] as const;
export type ProtocolEra = (typeof PROTOCOL_ERAS)[number];

/** MCP protocol versions are dates (`2025-11-25`, `2026-07-28`). */
export const PROTOCOL_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Largest `server/discover` result kept (serialized JSON); a larger one is not stored. */
export const PROTOCOL_DISCOVER_MAX_BYTES = 16 * 1024;

export interface ConnectorProtocol {
  readonly era: ProtocolEra;
  readonly version: string;
  /** Modern era only: the server's `server/discover` result, when within the cap. */
  readonly discover?: Record<string, unknown>;
}

const protocolSchema = z.strictObject({
  era: z.enum(PROTOCOL_ERAS),
  version: z.string().regex(PROTOCOL_VERSION_PATTERN),
  discover: z.record(z.string(), z.unknown()).optional(),
});

/** A protocol record from outside (the proxy's probe answer), or undefined when it does not parse. */
export function parseConnectorProtocol(value: unknown): ConnectorProtocol | undefined {
  const parsed = protocolSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { era, version, discover } = parsed.data;
  if (era === "legacy") return discover === undefined ? { era, version } : undefined;
  if (discover === undefined) return { era, version };
  const size = Buffer.byteLength(JSON.stringify(discover), "utf8");
  return size <= PROTOCOL_DISCOVER_MAX_BYTES ? { era, version, discover } : { era, version };
}

export interface ProtocolColumns {
  readonly protocolEra: ProtocolEra | null;
  readonly protocolVersion: string | null;
  readonly protocolDiscover: Record<string, unknown> | null;
}

/** The `connectors` columns that hold `p` (all null for no record). */
export function protocolColumns(p: ConnectorProtocol | undefined): ProtocolColumns {
  return {
    protocolEra: p?.era ?? null,
    protocolVersion: p?.version ?? null,
    protocolDiscover: p?.discover ?? null,
  };
}

/** The stored record of a `connectors` row, or undefined before its first probe since KOBE-1012. */
export function connectorProtocolOf(row: {
  readonly protocolEra: string | null;
  readonly protocolVersion: string | null;
  readonly protocolDiscover: unknown;
}): ConnectorProtocol | undefined {
  if (row.protocolEra === null || row.protocolVersion === null) return undefined;
  return parseConnectorProtocol({
    era: row.protocolEra,
    version: row.protocolVersion,
    ...(row.protocolDiscover === null || row.protocolDiscover === undefined
      ? {}
      : { discover: row.protocolDiscover }),
  });
}

/**
 * Whether the era or version moved (D-2: audited, never re-approval). A first record is not a
 * change, nor is a different `server/discover` result for the same version.
 */
export function protocolChanged(
  before: ConnectorProtocol | undefined,
  after: ConnectorProtocol | undefined,
): boolean {
  if (before === undefined || after === undefined) return false;
  return before.era !== after.era || before.version !== after.version;
}
