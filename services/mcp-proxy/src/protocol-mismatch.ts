import { injectTraceHeaders } from "@kaiju/telemetry";

/**
 * Tells the server a call found a connector's stored MCP protocol stale (KOBE-1012), so it
 * re-probes the connector and records what the server speaks now. Fire and forget: the call has
 * already finished (it negotiated afresh, or failed), and a lost report only means the next
 * periodic refresh catches up. One report per connector per {@link MISMATCH_REPORT_INTERVAL_MS}
 * from this pod; the server also bounds re-probes per connector.
 */
export type ProtocolMismatchReporter = (connectorId: string) => void;

export const MISMATCH_REPORT_INTERVAL_MS = 60_000;
/** Connectors remembered for the interval; the oldest is forgotten first. */
const MAX_REMEMBERED = 1024;

export interface ProtocolMismatchOptions {
  /** The server's internal listener, e.g. http://kaiju-server:8082. */
  readonly baseUrl: string;
  /** What the proxy presents to that listener (KAIJU_MCP_INTERNAL_KEY). */
  readonly internalKey: string;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly onError?: (error: unknown) => void;
}

export function createProtocolMismatchReporter(
  options: ProtocolMismatchOptions,
): ProtocolMismatchReporter {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const lastSent = new Map<string, number>();
  return (connectorId) => {
    const at = now();
    const last = lastSent.get(connectorId);
    if (last !== undefined && at - last < MISMATCH_REPORT_INTERVAL_MS) return;
    lastSent.delete(connectorId);
    if (lastSent.size >= MAX_REMEMBERED) {
      const oldest = lastSent.keys().next();
      if (!oldest.done) lastSent.delete(oldest.value);
    }
    lastSent.set(connectorId, at);
    const url = `${options.baseUrl}/internal/v1/mcp/connectors/${encodeURIComponent(connectorId)}/protocol-mismatch`;
    void doFetch(url, {
      method: "POST",
      headers: injectTraceHeaders({ authorization: `Bearer ${options.internalKey}` }),
      signal: AbortSignal.timeout(options.timeoutMs),
      redirect: "error",
    })
      .then((res) => res.body?.cancel())
      .catch((error: unknown) => options.onError?.(error));
  };
}
