import { timingSafeEqual, createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { MetricsRegistry } from "./registry.js";

export interface MetricsServerOptions {
  readonly registry: MetricsRegistry;
  readonly port: number;
  /** Default all interfaces: the scraper reaches the pod IP; NetworkPolicy decides who may. */
  readonly host?: string;
  /** When set, a scrape must send `Authorization: Bearer <token>`. */
  readonly token?: string;
  readonly onError?: (err: unknown) => void;
}

export interface MetricsServer {
  readonly port: number;
  close(): Promise<void>;
}

const CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

const digest = (s: string) => createHash("sha256").update(s).digest();

function authorized(req: IncomingMessage, expected: Buffer | undefined): boolean {
  if (!expected) return true;
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return false;
  // Equal-length digests, so the comparison takes the same time whatever was sent.
  return timingSafeEqual(digest(header.slice(7)), expected);
}

/**
 * The metrics listener (KOBE-854): its own port, never the public API's, never routed by the
 * ingress, admitted by NetworkPolicy from the configured scraper only. `GET /metrics` only.
 */
export async function startMetricsServer(options: MetricsServerOptions): Promise<MetricsServer> {
  const expected = options.token === undefined ? undefined : digest(options.token);
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" }).end();
      return;
    }
    if (!authorized(req, expected)) {
      res.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    options.registry.text().then(
      (body) => {
        res.writeHead(200, { "content-type": CONTENT_TYPE });
        res.end(req.method === "HEAD" ? undefined : body);
      },
      (err: unknown) => {
        options.onError?.(err);
        res.writeHead(500).end();
      },
    );
  };
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, handle);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
