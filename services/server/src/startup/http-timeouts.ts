import type { Server } from "node:http";

/**
 * Keep-alive of the user-facing listener (KOBE-1155). The ingress proxy pools its connections to
 * the pods and reuses one for up to its idle timeout (Traefik: 90 s); Node's default keep-alive is
 * 5 s. A request the proxy writes onto a connection Node is closing at that moment fails at the
 * proxy (a 502 for a request it cannot replay), so the server keeps idle connections open longer
 * than the proxy does and the proxy always closes first.
 */
export function applyKeepAlive(server: Server, keepAliveMs: number): void {
  server.keepAliveTimeout = keepAliveMs;
  // The next request's head on a reused connection must never be cut by the head timer first.
  server.headersTimeout = Math.max(server.headersTimeout, keepAliveMs + 1_000);
}
