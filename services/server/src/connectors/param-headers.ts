import { scanParamHeaders, type ParamHeader } from "@kaiju/db";

/**
 * The `param_headers` of a call to a pinned tool (KOBE-1013): the arguments its `x-mcp-header`
 * declarations send as `Mcp-Param-{name}` headers, from the pinned input schema only (never the
 * live one, never the caller). Empty, and then absent, when there are none. A stored tool with
 * invalid declarations never gets here (`parseToolsSnapshot` drops it); if one did, it would get
 * no headers rather than ones nobody approved.
 */
export function paramHeadersOf(inputSchema: unknown): { param_headers?: ParamHeader[] } {
  const scan = scanParamHeaders(inputSchema);
  return scan.ok && scan.headers.length > 0 ? { param_headers: scan.headers } : {};
}
