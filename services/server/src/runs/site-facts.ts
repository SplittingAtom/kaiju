import type { SiteFactsReader } from "../connectors/site-credential-store.js";
import type { RunAgentResolver } from "./seams.js";

/**
 * KOBE-934: gives the run-start resolver the thread owner's Site credential facts. The resolver
 * runs inside the run-start team transaction, where a user table cannot be read, so the facts come
 * from `read` (a `withUser()` transaction on the server's own small Site facts pool, never the
 * main pool: see deps.ts). A skill eval reads no personal credentials (KOBE-325), so none.
 */
export function withSiteCredentialFacts(
  base: RunAgentResolver,
  read: SiteFactsReader,
): RunAgentResolver {
  return {
    ...base,
    siteCredentialFacts: read,
    async resolve(tx, input) {
      if (input.siteCredentialFacts !== undefined || input.skillEval)
        return base.resolve(tx, input);
      return base.resolve(tx, { ...input, siteCredentialFacts: await read(input.ownerUserId) });
    },
  };
}
