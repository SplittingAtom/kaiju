import { z } from "zod";
import type { UpstreamEra, UpstreamEraHint, UpstreamFailure, UpstreamResult } from "./upstream.js";

/**
 * The MCP protocol a connector's server was last seen speaking, as the server stored it at pin or
 * refresh time (KOBE-1012, MCP-1b) and hands the proxy with a call's allow or an app call's
 * registry lookup. A call starts its upstream session from it (no `server/discover` round trip
 * for a modern server, no doomed probe for a legacy one); when the session finds it stale it
 * negotiates afresh (KOBE-1011), and {@link watchProtocol} asks the server for a re-probe.
 */
export const storedProtocolSchema = z.object({
  era: z.enum(["modern", "legacy"]),
  version: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  discover: z.record(z.string(), z.unknown()).optional(),
});
export type StoredProtocol = z.infer<typeof storedProtocolSchema>;

/** A stored protocol from a server answer, or undefined when absent or unreadable (never fatal). */
export function readStoredProtocol(value: unknown): StoredProtocol | undefined {
  const parsed = storedProtocolSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The session hint: a legacy record skips the probe; a modern one needs the server's
 * `server/discover` result (without it the session discovers as usual).
 */
export function eraHintOf(p: StoredProtocol | undefined): UpstreamEraHint | undefined {
  if (p === undefined) return undefined;
  if (p.era === "legacy") return { kind: "legacy" };
  return p.discover === undefined ? undefined : { kind: "modern", discover: p.discover };
}

/**
 * Failures that a server speaking another era or version than recorded explains: the record may
 * be stale even though the session did not renegotiate (e.g. a modern call refused by a server
 * that went legacy-only). A plain HTTP error (5xx, 429) is not one: a flapping upstream must not
 * force re-probes.
 */
const ERA_FAILURES: ReadonlySet<UpstreamFailure | "rpc_error"> = new Set([
  "unsupported_version",
  "header_mismatch",
  "protocol_error",
]);

export interface ProtocolWatch {
  /** Pass on the upstream call (`era`, `onEra`). */
  readonly session: { readonly era?: UpstreamEraHint; readonly onEra: (e: UpstreamEra) => void };
  /** After the call: asks for a re-probe when the record proved stale. */
  settle(result: UpstreamResult): void;
}

/**
 * Starts a call from `stored` and reports a mismatch (once) when the session negotiated another
 * era or version than recorded, or a call started from the record failed in a way a changed
 * protocol explains. Nothing is reported for a connector with no record yet (its next refresh
 * records one).
 */
export function watchProtocol(
  stored: StoredProtocol | undefined,
  onMismatch: () => void,
): ProtocolWatch {
  const era = eraHintOf(stored);
  let seen: UpstreamEra | undefined;
  return {
    session: {
      ...(era === undefined ? {} : { era }),
      onEra: (e) => {
        seen = e;
      },
    },
    settle(result) {
      if (stored === undefined) return;
      const moved =
        seen !== undefined && (seen.kind !== stored.era || seen.version !== stored.version);
      const failedOnIt = era !== undefined && !result.ok && ERA_FAILURES.has(result.failure);
      if (moved || failedOnIt) onMismatch();
    },
  };
}
