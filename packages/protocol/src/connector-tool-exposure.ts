/**
 * How a connector's tools reach the model (KOBE-1067, Chris 2026-12-23). Pi 1.10 offers two ways:
 *
 * - `direct`: every tool is declared to the model on every call, schema and all.
 * - `deferred`: no connector tool is declared up front. Pi lists the connector in the system
 *   prompt (`mcp_servers`) and declares `tool_search`; the model searches, and the matches are
 *   declared from the next call on (and stay declared on that branch, so the prompt cache holds).
 *
 * A Site admin sets each connector to `direct`, `deferred` or `auto` (the default): `auto` defers
 * a connector whose run is offered MORE than {@link DEFERRED_TOOLS_THRESHOLD} of its tools. This
 * file is the one place the rule and its number live; the server applies it per run
 * (`services/server/src/runs/run-mcp.ts`) and the Site console and guide quote it.
 */
export const CONNECTOR_TOOL_EXPOSURES = ["auto", "direct", "deferred"] as const;
export type ConnectorToolExposure = (typeof CONNECTOR_TOOL_EXPOSURES)[number];
export const CONNECTOR_TOOL_EXPOSURE_DEFAULT: ConnectorToolExposure = "auto";

/** `auto` defers a connector offering a run more tools than this (15: Chris 2026-12-23). */
export const DEFERRED_TOOLS_THRESHOLD = 15;

/** What Pi is told for one connector in one run. */
export type RunToolExposure = "direct" | "deferred";

/** The setting from its stored text: anything unknown is the default (`auto`). */
export function parseConnectorToolExposure(value: unknown): ConnectorToolExposure {
  return typeof value === "string" &&
    (CONNECTOR_TOOL_EXPOSURES as readonly string[]).includes(value)
    ? (value as ConnectorToolExposure)
    : CONNECTOR_TOOL_EXPOSURE_DEFAULT;
}

/** The exposure for a connector whose run is offered `toolCount` of its tools. */
export function runToolExposure(
  setting: ConnectorToolExposure,
  toolCount: number,
): RunToolExposure {
  if (setting === "auto") return toolCount > DEFERRED_TOOLS_THRESHOLD ? "deferred" : "direct";
  return setting;
}
