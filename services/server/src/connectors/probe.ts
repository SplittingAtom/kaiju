import { parseConnectorProtocol, type ConnectorProtocol } from "@kaiju/db";
import { z } from "zod";
import { readCapped } from "../http/read-capped.js";

/**
 * The server's client for the MCP proxy's probe endpoint (KOBE-101): the proxy fetches a
 * connector's live `tools/list` (and the `ui://` templates its tools name, KOBE-433) under the
 * address policy and size/time caps; the server only pins what comes back. Any failure to reach or understand the proxy is `proxy_unavailable`.
 */
export type ProbeFailure =
  | "url_not_allowed"
  | "forbidden_address"
  | "unreachable"
  | "timeout"
  | "auth_required"
  | "http_error"
  | "protocol_error"
  | "too_large"
  | "rpc_error"
  | "proxy_unavailable";

export type ProbeResult =
  | {
      readonly ok: true;
      readonly tools: readonly unknown[];
      /**
       * The `ui://` templates the tools name (KOBE-433), as the proxy read them (validated by
       * templates.ts). Absent when the prober did not report any (refresh then leaves them alone).
       */
      readonly uiResources?: readonly unknown[];
      /** The proxy skipped the template part (e.g. `resources/list` failed): templates stay. */
      readonly uiSkipped?: string;
      /**
       * The MCP protocol the probe's session negotiated (KOBE-1012); absent from a proxy older
       * than that (the stored record then stays as it is).
       */
      readonly protocol?: ConnectorProtocol;
    }
  | { readonly ok: false; readonly failure: ProbeFailure };

/** How a probe's secret is labelled for the proxy; both reach the upstream as a bearer token. */
export type ProbeCredentialKind = "api_key" | "access_token";

export interface ConnectorProbe {
  /**
   * `secret`: a site admin's key or OAuth access token (or the site key), for a connector that
   * needs one (sent to the proxy, never stored); `kind` says which (default `api_key`).
   * `connectorId`: the registered connector `url` belongs to; the proxy checks the URL against
   * the registry before it connects (KOBE-693).
   */
  probe(
    url: string,
    secret: string | undefined,
    connectorId: string,
    kind?: ProbeCredentialKind,
  ): Promise<ProbeResult>;
}

const FAILURES = [
  "url_not_allowed",
  "forbidden_address",
  "unreachable",
  "timeout",
  "auth_required",
  "http_error",
  "protocol_error",
  "too_large",
  "rpc_error",
] as const;

const answerSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    tools: z.array(z.unknown()),
    ui_resources: z.array(z.unknown()).optional(),
    ui_resources_skipped: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .optional(),
    // Checked by parseConnectorProtocol: one it cannot read is ignored, not a failed probe.
    protocol: z.unknown().optional(),
  }),
  z.object({ ok: z.literal(false), failure: z.enum(FAILURES) }),
]);

/** The proxy caps an upstream call at 55 s by default; the server waits a little longer. */
export const PROBE_TIMEOUT_MS = 60_000;

export interface ProxyProbeOptions {
  /** The MCP proxy's base URL, e.g. http://kaiju-mcp-proxy. */
  readonly baseUrl: string;
  readonly internalKey: string;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
}

/**
 * Largest proxy answer the server reads (KOBE-884): the proxy passes on at most 12 MiB of template
 * text per probe, counted JSON-escaped (`UI_RESOURCES_MAX_TOTAL_BYTES` in mcp-proxy: four 3 MiB
 * templates; past it the template part is skipped), plus 8 MiB for the tools and the envelope, as
 * before. Reading it holds the chunks, their concatenation, the string and the parsed answer at
 * once: about 5x this, ~100 MiB at worst, briefly, per probe.
 */
export const PROBE_MAX_ANSWER_BYTES = 20 * 1024 * 1024;

export function createProxyProbe(options: ProxyProbeOptions): ConnectorProbe {
  const doFetch = options.fetch ?? fetch;
  const post = (body: Record<string, unknown>) =>
    doFetch(`${options.baseUrl}/internal/v1/probe`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.internalKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs),
      redirect: "error",
    });
  return {
    async probe(url, secret, connectorId, kind = "api_key") {
      const base = {
        connector_id: connectorId,
        url,
        ...(secret === undefined
          ? {}
          : kind === "access_token"
            ? { access_token: secret }
            : { api_key: secret }),
      };
      try {
        let res = await post({ ...base, ui_resources: true });
        // A proxy older than KOBE-433 refuses the field: probe the tools alone (review LOW-1);
        // without `uiResources` the refresh leaves the templates as they are.
        let outdated = false;
        if (res.status === 400) {
          await res.body?.cancel();
          res = await post(base);
          outdated = true;
        }
        if (res.status !== 200) {
          await res.body?.cancel();
          return { ok: false, failure: "proxy_unavailable" };
        }
        const text = await readCapped(res, PROBE_MAX_ANSWER_BYTES);
        if (text === undefined) return { ok: false, failure: "too_large" };
        const parsed = answerSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return { ok: false, failure: "proxy_unavailable" };
        if (!parsed.data.ok) return parsed.data;
        const { tools, ui_resources: uiResources, ui_resources_skipped: uiSkipped } = parsed.data;
        const protocol = parseConnectorProtocol(parsed.data.protocol);
        return {
          ok: true,
          tools,
          ...(protocol === undefined ? {} : { protocol }),
          ...(uiResources === undefined ? {} : { uiResources }),
          ...(outdated
            ? { uiSkipped: "proxy_outdated" }
            : uiSkipped === undefined
              ? {}
              : { uiSkipped }),
        };
      } catch {
        return { ok: false, failure: "proxy_unavailable" };
      }
    },
  };
}

/** Used when no proxy is configured: registering works, pinning reports it cannot run. */
export const NO_PROBE: ConnectorProbe = {
  probe: () => Promise.resolve({ ok: false, failure: "proxy_unavailable" }),
};
