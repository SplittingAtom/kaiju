import { discoverAuthServer } from "./discovery.js";
import type { OauthIo } from "./http.js";

/**
 * Which authorization server a connector's MCP server names now (KOBE-1014): grants are bound to
 * the issuer that issued them, so a refresh first checks that the connector still uses that
 * issuer. Discovery costs a few requests, so its answer is kept per connector URL for a while,
 * and a sign-in's own discovery refreshes it. A discovery that fails answers `undefined`
 * ("unknown"), never a guess: the caller then keeps today's behaviour.
 */
export const ISSUER_TTL_MS = 10 * 60_000;
/** A refresh waits at most this long for discovery before it goes on without the check. */
export const ISSUER_LOOKUP_DEADLINE_MS = 3_000;
const MAX_ENTRIES = 1000;

export interface IssuerLookup {
  /** The issuer the connector's protected resource metadata names now; undefined if unknown. */
  issuerOf(io: OauthIo, connectorUrl: string): Promise<string | undefined>;
  /** Records what a discovery just found (a sign-in's). */
  remember(connectorUrl: string, issuer: string): void;
}

export function createIssuerCache(
  options: { readonly ttlMs?: number; readonly deadlineMs?: number; now?: () => number } = {},
): IssuerLookup & { clear(): void } {
  const ttl = options.ttlMs ?? ISSUER_TTL_MS;
  const deadline = options.deadlineMs ?? ISSUER_LOOKUP_DEADLINE_MS;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { issuer: string; at: number }>();

  const remember = (url: string, issuer: string) => {
    entries.delete(url);
    if (entries.size >= MAX_ENTRIES) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(url, { issuer, at: now() });
  };

  return {
    remember,
    clear: () => entries.clear(),
    async issuerOf(io, url) {
      const kept = entries.get(url);
      if (kept && now() - kept.at < ttl) return kept.issuer;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), deadline);
      });
      try {
        const found = await Promise.race([
          discoverAuthServer(io, url).then(
            (info) => info.issuer,
            () => undefined,
          ),
          late,
        ]);
        if (found !== undefined) remember(url, found);
        return found;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** This process's cache, shared by the sign-in flow and the refresh. */
export const issuerCache = createIssuerCache();
