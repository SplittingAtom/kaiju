import { kaijuMetrics } from "@kaiju/telemetry";

/** Outcomes after the server allowed the call: the connector id is then a real, enabled one. */
const DECIDED = new Set(["ok", "upstream_failed", "error", "failed"]);

/**
 * MCP proxy call metrics (KOBE-854). The connector id comes from the sandbox's URL, so it is a
 * label only for calls the server allowed (bounded by the connector registry); refused and
 * denied calls carry `unverified`.
 */
export function recordMcpCall(connectorId: string, outcome: string, startedMs: number): void {
  const connector = DECIDED.has(outcome) ? connectorId : "unverified";
  kaijuMetrics.mcpCalls.inc({ connector, outcome });
  kaijuMetrics.mcpCallDuration.observe({ connector }, (Date.now() - startedMs) / 1000);
}
