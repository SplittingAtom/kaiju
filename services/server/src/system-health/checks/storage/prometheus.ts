/**
 * The optional Prometheus source of the System health checks (KOBE-929, spec §5.2): instant
 * queries against `systemHealth.prometheus.url`, with the chart's bearer token when set. Only the
 * fixed queries below are ever sent (never one from a request), each bounded by a timeout. A
 * failure is an answer with a fixed reason, never the error's text (it may name internal hosts).
 */

/** The queries, fixed in code. `{ns}` is replaced by a namespace already checked as a DNS label. */
export const PROM_QUERIES = {
  /** Root filesystem used share per node (node_exporter). */
  nodeDisk:
    '1 - node_filesystem_avail_bytes{mountpoint="/",fstype!~"tmpfs|overlay|squashfs"}' +
    ' / node_filesystem_size_bytes{mountpoint="/",fstype!~"tmpfs|overlay|squashfs"}',
  /** Used share per PVC (kubelet volume stats). */
  volumes:
    "max by (namespace, persistentvolumeclaim) " +
    "(kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes)",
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

export type PromFailure =
  /** systemHealth.prometheus.url is empty. */
  | "not_configured"
  /** Connection refused, DNS, timeout, 5xx. */
  | "unreachable"
  /** 401 or 403: the bearer token is missing or wrong. */
  | "unauthorized"
  /** Anything else: a 4xx, a body that is not a Prometheus answer. */
  | "bad_answer";

export interface PromSample {
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

export type PromResult =
  | { readonly ok: true; readonly samples: readonly PromSample[] }
  | { readonly ok: false; readonly reason: PromFailure };

export interface PrometheusClient {
  query(name: PromQueryName, params?: { readonly ns?: string }): Promise<PromResult>;
}

/** The fixed reason sentences of `PromFailure` (spec §6.3). */
export const PROM_REASON: Readonly<Record<PromFailure, string>> = {
  not_configured: "Prometheus not configured",
  unreachable: "Prometheus not reachable",
  unauthorized: "Prometheus refused Kaiju's token",
  bad_answer: "Prometheus gave no usable answer",
};

export const NOT_CONFIGURED: PrometheusClient = {
  query: () => Promise.resolve({ ok: false, reason: "not_configured" }),
};

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

/** The query text for `name`; throws for a parameter that is not a DNS label. */
export function queryText(name: PromQueryName, params: { readonly ns?: string } = {}): string {
  const q: string = PROM_QUERIES[name];
  if (!q.includes("{ns}")) return q;
  if (params.ns === undefined || !DNS_LABEL.test(params.ns)) {
    throw new TypeError("namespace must be a DNS label");
  }
  return q.replace("{ns}", params.ns);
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
}): PrometheusClient {
  if (!options.url) return NOT_CONFIGURED;
  const base = options.url.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROM_TIMEOUT_MS;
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
        body = await res.json();
      } catch {
        return { ok: false, reason: "bad_answer" };
      }
      const samples = res.ok ? parseVector(body) : undefined;
      return samples === undefined ? { ok: false, reason: "bad_answer" } : { ok: true, samples };
    },
  };
}
