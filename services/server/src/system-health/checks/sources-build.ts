import { connect } from "node:tls";
import type { Config } from "../../config.js";
import type { ServerDeps } from "../../deps.js";
import type { SandboxRuntime } from "../../sandbox/runtime.js";
import { egressProxyUrl } from "../../skills/mirror/config.js";
import { createCnpgReader } from "./data/cnpg-reader.js";
import type { ServiceProbe, Sh3Sources, TlsProbeResult } from "./sources.js";

/** Bound on each `/healthz` probe and on the TLS handshake (spec §4.4: 2 s). */
export const PROBE_TIMEOUT_MS = 2_000;
const TLS_TIMEOUT_MS = 5_000;

/** GET `<base>/healthz`: true on a 2xx within the bound; any failure is false (never its text). */
export function healthzProbe(
  base: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
): ServiceProbe {
  const url = new URL("/healthz", base).toString();
  return async () => {
    try {
      const res = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      await res.body?.cancel().catch(() => undefined);
      return res.ok;
    } catch {
      return false;
    }
  };
}

/**
 * A TLS handshake to the public URL's host (the address members use), checking the chain and the
 * name as a browser would: `invalid` when they fail, else the certificate's expiry. Undefined for
 * an http URL. The handshake's own error text is never kept (it can hold addresses).
 */
export function tlsProbe(
  publicUrl: string,
  timeoutMs = TLS_TIMEOUT_MS,
): (() => Promise<TlsProbeResult>) | undefined {
  const u = new URL(publicUrl);
  if (u.protocol !== "https:") return undefined;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const port = u.port === "" ? 443 : Number(u.port);
  return () =>
    new Promise<TlsProbeResult>((resolve) => {
      let done = false;
      const finish = (r: TlsProbeResult) => {
        if (done) return;
        done = true;
        socket.destroy();
        resolve(r);
      };
      const socket = connect({ host, port, servername: host, rejectUnauthorized: false });
      socket.setTimeout(timeoutMs, () => finish({ ok: false, reason: "unreachable" }));
      socket.once("error", () => finish({ ok: false, reason: "unreachable" }));
      socket.once("secureConnect", () => {
        if (!socket.authorized) return finish({ ok: false, reason: "invalid" });
        const validTo = new Date(socket.getPeerCertificate().valid_to);
        finish(
          Number.isNaN(validTo.getTime())
            ? { ok: false, reason: "invalid" }
            : { ok: true, validTo },
        );
      });
    });
}

/** The SH-3 sources of the server process (KOBE-930); each only when its part is configured. */
export function buildSh3Sources(o: {
  readonly config: Config;
  readonly deps: ServerDeps;
  readonly sandbox: SandboxRuntime | undefined;
}): Sh3Sources {
  const { config, deps, sandbox } = o;
  const cluster = config.systemHealth.cnpgCluster;
  const tls = config.auth ? tlsProbe(config.auth.publicUrl) : undefined;
  return {
    auditAnchor: () => deps.auditAnchor.verification(),
    auditForwarding: deps.auditForwardingDestinations,
    mailConfigured: config.smtp !== undefined,
    cnpgExpected: Boolean(cluster),
    proxies: {
      ...(config.mcpProxyUrl ? { mcp_proxy: healthzProbe(config.mcpProxyUrl) } : {}),
      ...(sandbox ? { egress_proxy: healthzProbe(egressProxyUrl(sandbox.settings)) } : {}),
    },
    ...(tls ? { tls } : {}),
    ...pgVolumeOf(config, sandbox),
    ...(sandbox && cluster
      ? {
          cnpg: createCnpgReader({
            kube: sandbox.kube,
            namespace: sandbox.settings.releaseNamespace,
            cluster,
          }),
        }
      : {}),
  };
}

/**
 * Where the database's volumes are (KOBE-966): the chart's CNPG cluster in the release namespace
 * (known only with the sandbox runtime's settings), else the configured external volume.
 */
function pgVolumeOf(
  config: Config,
  sandbox: SandboxRuntime | undefined,
): Pick<Sh3Sources, "pgVolume"> {
  const cluster = config.systemHealth.cnpgCluster;
  if (cluster && sandbox) {
    return { pgVolume: { namespace: sandbox.settings.releaseNamespace, cluster } };
  }
  const external = config.systemHealth.pgVolume;
  return external ? { pgVolume: external } : {};
}
