import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import {
  collectorLookup,
  endpointPort,
  resolveAll,
  type CollectorEgress,
  type Resolve,
} from "@kaiju/telemetry";

/**
 * Test connection (KOBE-643): one minimal OTLP/HTTP JSON export (a single span named
 * `kaiju.connection_test`) to `<endpoint>/v1/traces` with the configured headers, from the server
 * pod. A Site endpoint connects only to addresses inside the chart's allowed list (checked at
 * connect, like the exporter). Redirects are never followed. The report carries an outcome, the
 * HTTP status and a fixed message: never a header, the response body or the URL.
 */
export type ProbeOutcome =
  | "ok"
  | "unauthorized"
  | "http_status"
  | "redirect"
  | "dns"
  | "refused"
  | "tls"
  | "timeout"
  | "address_not_allowed"
  | "unreachable";

export interface ProbeReport {
  readonly ok: boolean;
  readonly outcome: ProbeOutcome;
  readonly status: number | null;
  readonly message: string;
  readonly durationMs: number;
}

export interface ProbeTarget {
  readonly endpoint: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Set for an endpoint from the Site console: connect only inside these entries. */
  readonly restrictTo?: readonly CollectorEgress[];
}

export const PROBE_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 64 * 1024;

const MESSAGES: Record<ProbeOutcome, string> = {
  ok: "The collector accepted a test span.",
  unauthorized: "The collector refused the credentials: check the auth headers.",
  http_status: "The collector answered with an error status.",
  redirect: "The collector answered with a redirect, which is never followed: use the final URL.",
  dns: "The host name does not resolve from the server.",
  refused: "The connection was refused: nothing listens on that address and port.",
  tls: "The TLS handshake failed: check the certificate (a private CA goes in server.extraCaBundle).",
  timeout: "The collector did not answer in time (a NetworkPolicy may be dropping the traffic).",
  address_not_allowed:
    "The host resolves to an address outside the Helm value telemetry.allowedEgress.",
  unreachable: "The collector could not be reached.",
};

/** A minimal OTLP/HTTP JSON export with one span. */
export function probeBody(now = Date.now()): string {
  const start = BigInt(now) * 1_000_000n;
  return JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: "service.name", value: { stringValue: "kaiju-connection-test" } }],
        },
        scopeSpans: [
          {
            scope: { name: "kaiju" },
            spans: [
              {
                traceId: randomBytes(16).toString("hex"),
                spanId: randomBytes(8).toString("hex"),
                name: "kaiju.connection_test",
                kind: 1,
                startTimeUnixNano: start.toString(),
                endTimeUnixNano: (start + 1_000_000n).toString(),
              },
            ],
          },
        ],
      },
    ],
  });
}

const TLS_CODE = /^(CERT_|ERR_TLS|ERR_SSL|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH)/;

/** The outcome of a failed request, from its error code only. */
export function classifyError(err: unknown): ProbeOutcome {
  const e = err as { code?: unknown; message?: unknown } | undefined;
  const code = typeof e?.code === "string" ? e.code : "";
  const message = typeof e?.message === "string" ? e.message : "";
  if (message === "collector address not allowed") return "address_not_allowed";
  if (message === "timeout" || code === "ETIMEDOUT") return "timeout";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") return "dns";
  if (code === "ECONNREFUSED") return "refused";
  if (TLS_CODE.test(code) || /certificate|ssl|tls/i.test(message)) return "tls";
  return "unreachable";
}

function outcomeOf(status: number): ProbeOutcome {
  if (status >= 200 && status < 300) return "ok";
  if (status >= 300 && status < 400) return "redirect";
  if (status === 401 || status === 403) return "unauthorized";
  return "http_status";
}

export async function probeCollector(
  target: ProbeTarget,
  options: { readonly timeoutMs?: number; readonly resolve?: Resolve } = {},
): Promise<ProbeReport> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const report = (outcome: ProbeOutcome, status: number | null): ProbeReport => ({
    ok: outcome === "ok",
    outcome,
    status,
    message:
      outcome === "http_status" && status !== null
        ? `The collector answered HTTP ${status}.`
        : MESSAGES[outcome],
    durationMs: Date.now() - started,
  });
  try {
    new URL(target.endpoint);
  } catch {
    return report("unreachable", null);
  }
  try {
    const status = await postOtlp(target, probeBody(), "application/json", {
      timeoutMs,
      ...(options.resolve ? { resolve: options.resolve } : {}),
    });
    return report(outcomeOf(status), status);
  } catch (err) {
    return report(classifyError(err), null);
  }
}

/**
 * One OTLP/HTTP export to `<endpoint>/v1/traces`: the Test connection's span, and the egress
 * proxy's spans the server relays (KOBE-643). Resolves the status; the answer's body is drained
 * and dropped; redirects are not followed. Rejects on a connection failure.
 */
export function postOtlp(
  target: ProbeTarget,
  body: string | Uint8Array,
  contentType: string,
  options: { readonly timeoutMs?: number; readonly resolve?: Resolve } = {},
): Promise<number> {
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const url = new URL(`${target.endpoint.replace(/\/+$/, "")}/v1/traces`);
  const transport = url.protocol === "https:" ? https : http;
  const lookup = target.restrictTo
    ? collectorLookup(target.restrictTo, endpointPort(url), options.resolve ?? resolveAll)
    : undefined;
  return new Promise<number>((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: "POST",
        headers: {
          ...target.headers,
          "content-type": contentType,
          "content-length": Buffer.byteLength(body),
        },
        ...(lookup ? { lookup } : {}),
        timeout: timeoutMs,
        agent: false,
      },
      (res) => {
        let size = 0;
        // Drained and dropped: the body may echo what was sent.
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) res.destroy();
        });
        res.on("close", () => resolve(res.statusCode ?? 0));
        res.on("error", () => resolve(res.statusCode ?? 0));
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
    req.on("close", () => clearTimeout(deadline));
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(body);
  });
}
