import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Name resolution for connector URLs (KOBE-1100, review CR-10), shared by the MCP proxy and the
 * server's connector URL check, as the egress proxy does it (`services/egress-proxy/src/resolver.ts`):
 * through c-ares, not getaddrinfo (no /etc/hosts), and as an absolute name (trailing dot), so a
 * pod's search domains (`*.svc.cluster.local`) never turn a short name such as `kaiju-postgres-rw`
 * into a cluster-internal service. Every address found is still checked by {@link AddressPolicy}.
 */

/** The two queries the resolver makes; tests pass a stub. */
export interface DnsQueries {
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
}

export interface AbsoluteResolverOptions {
  readonly timeoutMs: number;
  readonly tries?: number;
  /** Defaults to a c-ares resolver with the timeout and tries above. */
  readonly queries?: DnsQueries;
}

/** The host as an absolute DNS name (one trailing dot); an address literal is returned as is. */
export function absoluteName(host: string): string {
  if (isIP(host) !== 0) return host;
  return host.endsWith(".") ? host : `${host}.`;
}

/**
 * Resolves a host to every address it has (IPv4 first), as an absolute name. Rejects when it has
 * none; the error never names the host (it may come from a URL that carries a key).
 */
export function absoluteResolver(
  options: AbsoluteResolverOptions,
): (host: string) => Promise<string[]> {
  const queries =
    options.queries ?? new Resolver({ timeout: options.timeoutMs, tries: options.tries ?? 2 });
  return async (host) => {
    if (isIP(host) !== 0) return [host];
    const name = absoluteName(host);
    const settle = (p: Promise<string[]>) => p.catch(() => [] as string[]);
    const [v4, v6] = await Promise.all([
      settle(queries.resolve4(name)),
      settle(queries.resolve6(name)),
    ]);
    const all = [...v4, ...v6];
    if (all.length === 0) throw new Error("no addresses for that host name");
    return all;
  };
}
