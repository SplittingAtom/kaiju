import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * The web's metrics listener (KOBE-854): its own port (`KAIJU_METRICS_PORT`), never Next's,
 * never routed by the ingress, admitted by NetworkPolicy from the configured scraper only. The
 * web holds no domain state, so it serves the build info gauge only (`kaiju_build_info`, same
 * name and labels as every service; docs/metrics.md). Dependency-free: the Next bundle stays
 * free of the OpenTelemetry SDK.
 */

const LABEL = /^[A-Za-z0-9_.:/{}*@+-]{1,128}$/;
const label = (v: string | undefined) => (v && LABEL.test(v.trim()) ? v.trim() : "unknown");

export function webMetricsText(env: Readonly<Record<string, string | undefined>>): string {
  const labels = [
    `component="kaiju-web"`,
    `version="${label(env.KAIJU_BUILD_VERSION)}"`,
    `build_sha="${label(env.KAIJU_BUILD_SHA)}"`,
    `build_date="${label(env.KAIJU_BUILD_DATE)}"`,
    // KOBE-1000 (WN-4): MMDDYY-n, or none.
    `build_number="${/^\d{6}-\d{1,3}$/.test(env.KAIJU_BUILD_NUMBER?.trim() ?? "") ? env.KAIJU_BUILD_NUMBER?.trim() : "none"}"`,
  ].join(",");
  return [
    "# HELP kaiju_build_info Always 1; labels name the running build.",
    "# TYPE kaiju_build_info gauge",
    `kaiju_build_info{${labels}} 1`,
    "",
  ].join("\n");
}

export interface WebMetricsSettings {
  readonly port: number;
  readonly token: string | undefined;
}

/** The listener's settings, or null when no port is set (off). Throws on a malformed value. */
export function webMetricsSettings(
  env: Readonly<Record<string, string | undefined>>,
): WebMetricsSettings | null {
  const raw = env.KAIJU_METRICS_PORT?.trim();
  if (!raw) return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("Invalid configuration: KAIJU_METRICS_PORT must be a port number");
  }
  const token = env.KAIJU_METRICS_TOKEN?.trim() || undefined;
  if (token !== undefined && token.length < 16) {
    throw new Error("Invalid configuration: KAIJU_METRICS_TOKEN must be at least 16 characters");
  }
  return { port, token };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

function authorized(req: IncomingMessage, expected: Buffer | undefined): boolean {
  if (!expected) return true;
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") && timingSafeEqual(digest(header.slice(7)), expected);
}

export async function startWebMetrics(
  settings: WebMetricsSettings,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly port: number; readonly server: Server }> {
  const expected = settings.token === undefined ? undefined : digest(settings.token);
  const body = webMetricsText(env);
  const server = createServer((req, res) => {
    if ((req.url ?? "").split("?")[0] !== "/metrics") return void res.writeHead(404).end();
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();
    if (!authorized(req, expected)) {
      return void res.writeHead(401, { "www-authenticate": "Bearer" }).end();
    }
    res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
    res.end(req.method === "HEAD" ? undefined : body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(settings.port, () => resolve());
  });
  server.unref();
  return { port: (server.address() as AddressInfo).port, server };
}
