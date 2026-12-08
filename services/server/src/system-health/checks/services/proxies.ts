import type { SystemCheckDef } from "../../checks.js";
import { docsFor, FAST_MS, type Rated } from "../shared.js";
import type { ServiceProbe } from "../sources.js";

/**
 * The egress and MCP proxies answer their `/healthz` over the cluster Service (KOBE-930, spec
 * §4.4), in addition to their replicas in `deployments`. The probe is bounded (2 s) by its
 * builder; a failure is "not answering", never the error.
 */

export async function rateProxy(probe: ServiceProbe | undefined): Promise<Rated> {
  if (probe === undefined) return { status: "unknown", label: "Not visible to Kaiju" };
  const ok = await probe().catch(() => false);
  return ok
    ? { status: "green", label: "Answering its health check" }
    : { status: "red", label: "Not answering its health check" };
}

const proxyCheck = (id: "egress_proxy" | "mcp_proxy", title: string): SystemCheckDef => ({
  id,
  title,
  card: "services",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor(id),
  threshold: () => "Problem: no answer to its health check within 2 s",
  run: (ctx) => rateProxy(ctx.proxies?.[id]),
});

export const egressProxyCheck = proxyCheck("egress_proxy", "Egress proxy");
export const mcpProxyCheck = proxyCheck("mcp_proxy", "MCP proxy");
