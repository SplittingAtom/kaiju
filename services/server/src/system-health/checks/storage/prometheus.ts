/**
 * The optional Prometheus source of the System health checks (KOBE-929, spec §5.2): instant
 * queries against `systemHealth.prometheus.url`, with the chart's bearer token when set. Only the
 * fixed queries below are ever sent (never one from a request), each bounded by a timeout. A
 * failure is an answer with a fixed reason, never the error's text (it may name internal hosts).
 */

/**
 * The queries, fixed in code. `{ns}` is replaced by a namespace already checked as a DNS label,
 * `{prefix}` by the team namespace prefix (DNS label characters only, so no regex syntax).
 */
export const PROM_QUERIES = {
  /** Root filesystem used share per node (node_exporter). */
  nodeDisk:
    '1 - node_filesystem_avail_bytes{mountpoint="/",fstype!~"tmpfs|overlay|squashfs"}' +
    ' / node_filesystem_size_bytes{mountpoint="/",fstype!~"tmpfs|overlay|squashfs"}',
  /** Used share per PVC in team namespaces (kubelet volume stats), filtered by Prometheus. */
  volumes:
    "max by (namespace, persistentvolumeclaim) " +
    '(kubelet_volume_stats_used_bytes{namespace=~"{prefix}.+"} ' +
    '/ kubelet_volume_stats_capacity_bytes{namespace=~"{prefix}.+"})',
  /**
   * Used share of the database's volumes (KOBE-966): `{claims}` is a CloudNativePG cluster's data
   * and WAL claims (`<cluster>-<n>`, `<cluster>-<n>-wal`) or one named claim.
   */
  pgVolume:
    "max by (namespace, persistentvolumeclaim) " +
    '(kubelet_volume_stats_used_bytes{namespace="{ns}",persistentvolumeclaim=~"{claims}"} ' +
    '/ kubelet_volume_stats_capacity_bytes{namespace="{ns}",persistentvolumeclaim=~"{claims}"})',
  /** Largest clock offset of any node (node_exporter timex collector). */
  clockSkew: "max(abs(node_timex_offset_seconds))",
  /** Scrape targets in the release namespace (the chart's ServiceMonitors). */
  scrape: 'up{namespace="{ns}"}',
} as const;

export type PromQueryName = keyof typeof PROM_QUERIES;

/**
 * Prometheus answers within this, so a fast check (3 s in all) can still say "not reachable"
 * rather than time out without a reason (the spec's 5 s does not fit inside a fast check).
 */
export const PROM_TIMEOUT_MS = 2_500;

/**
 * The largest answer read (KOBE-950): a bigger one is refused, not parsed. The queries are filtered
 * server-side, so a real answer is far smaller (about 200 bytes a sample).
 */
export const PROM_MAX_BYTES = 2 * 1024 * 1024;

export type PromFailure =
  /** systemHealth.prometheus.url is empty. */
  | "not_configured"
  /** Connection refused, DNS, timeout, 5xx. */
  | "unreachable"
  /** 401 or 403: the bearer token is missing or wrong. */
  | "unauthorized"
  /** Anything else: a 4xx, a body that is not a Prometheus answer. */
  | "bad_answer"
  /** The answer is larger than `PROM_MAX_BYTES`. */
  | "too_large";

export interface PromSample {
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

export type PromResult =
  | { readonly ok: true; readonly samples: readonly PromSample[] }
  | { readonly ok: false; readonly reason: PromFailure };

export interface PromQueryParams {
  readonly ns?: string;
  readonly prefix?: string;
  /** `pgVolume`: the CloudNativePG cluster whose claims to match (a DNS label). */
  readonly cluster?: string;
  /** `pgVolume`: one claim by name (a DNS label), for an external Postgres in the cluster. */
  readonly claim?: string;
}

export interface PrometheusClient {
  query(name: PromQueryName, params?: PromQueryParams): Promise<PromResult>;
}

/** The fixed reason sentences of `PromFailure` (spec §6.3). */
export const PROM_REASON: Readonly<Record<PromFailure, string>> = {
  not_configured: "Prometheus not configured",
  unreachable: "Prometheus not reachable",
  unauthorized: "Prometheus refused Kaiju's token",
  bad_answer: "Prometheus gave no usable answer",
  too_large: "Prometheus answer too large",
};

export const NOT_CONFIGURED: PrometheusClient = {
  query: () => Promise.resolve({ ok: false, reason: "not_configured" }),
};

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

/** A namespace prefix: DNS label characters, may end in `-` (`kaiju-team-`). */
const NS_PREFIX = /^[a-z0-9][-a-z0-9]{0,61}$/;

/** The query text for `name`; throws for a parameter that is not a DNS label (or prefix). */
export function queryText(name: PromQueryName, params: PromQueryParams = {}): string {
  let q: string = PROM_QUERIES[name];
  if (q.includes("{ns}")) {
    if (params.ns === undefined || !DNS_LABEL.test(params.ns)) {
      throw new TypeError("namespace must be a DNS label");
    }
    q = q.replace("{ns}", params.ns);
  }
  if (q.includes("{prefix}")) {
    if (params.prefix === undefined || !NS_PREFIX.test(params.prefix)) {
      throw new TypeError("namespace prefix must be DNS label characters");
    }
    q = q.replaceAll("{prefix}", params.prefix);
  }
  if (q.includes("{claims}")) q = q.replaceAll("{claims}", claimsPattern(params));
  return q;
}

/** The `{claims}` regex: built from DNS labels only, so it carries no syntax of its own. */
function claimsPattern(params: PromQueryParams): string {
  if (params.cluster !== undefined && DNS_LABEL.test(params.cluster)) {
    return `${params.cluster}-[0-9]+(-wal)?`;
  }
  if (params.cluster === undefined && params.claim !== undefined && DNS_LABEL.test(params.claim)) {
    return params.claim;
  }
  throw new TypeError("database volume: a cluster or claim name (DNS label) is required");
}

/** The body as text, or undefined once it passes `max` bytes (reading stops there). */
async function boundedText(res: Response, max: number): Promise<string | undefined> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

type VectorBody = {
  status?: unknown;
  data?: { resultType?: unknown; result?: unknown };
};

/** The samples of an instant vector answer; undefined when the body is not one. */
export function parseVector(body: unknown): PromSample[] | undefined {
  const b = body as VectorBody;
  if (b?.status !== "success" || b.data?.resultType !== "vector") return undefined;
  if (!Array.isArray(b.data.result)) return undefined;
  const out: PromSample[] = [];
  for (const r of b.data.result as { metric?: unknown; value?: unknown }[]) {
    const v = Array.isArray(r.value) ? Number(r.value[1]) : Number.NaN;
    if (!Number.isFinite(v)) continue;
    const labels: Record<string, string> = {};
    if (r.metric && typeof r.metric === "object") {
      for (const [k, val] of Object.entries(r.metric)) {
        if (typeof val === "string") labels[k] = val;
      }
    }
    out.push({ labels, value: v });
  }
  return out;
}

export function createPrometheusClient(options: {
  readonly url: string | undefined;
  readonly token?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}): PrometheusClient {
  if (!options.url) return NOT_CONFIGURED;
  const base = options.url.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROM_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? PROM_MAX_BYTES;
  return {
    async query(name, params) {
      const url = `${base}/api/v1/query?query=${encodeURIComponent(queryText(name, params))}`;
      let res: Response;
      try {
        res = await doFetch(url, {
          headers: {
            accept: "application/json",
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
      } catch {
        return { ok: false, reason: "unreachable" };
      }
      if (res.status === 401 || res.status === 403) return { ok: false, reason: "unauthorized" };
      if (res.status >= 500) return { ok: false, reason: "unreachable" };
      let body: unknown;
      try {
        const text = await boundedText(res, maxBytes);
        if (text === undefined) return { ok: false, reason: "too_large" };
        body = JSON.parse(text);
      } catch {
        return { ok: false, reason: "bad_answer" };
      }
      const samples = res.ok ? parseVector(body) : undefined;
      return samples === undefined ? { ok: false, reason: "bad_answer" } : { ok: true, samples };
    },
  };
}
