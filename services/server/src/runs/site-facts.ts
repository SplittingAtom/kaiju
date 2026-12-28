import type { SiteCredentialFact, SiteFactsReader } from "../connectors/site-credential-store.js";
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

/**
 * KOBE-1152: a member's Site credential facts, read on the Site facts pool while their send opens
 * its transaction, so the run start does not wait for the read (a `withUser()` transaction of its
 * own: four statements, more on a new session) under the thread lock. The facts were never part
 * of the run-start transaction's snapshot (another transaction, another pool), so reading them a
 * few milliseconds earlier serves nothing older in kind; the MCP proxy checks the credential
 * itself again on every call (`readSiteCredential`).
 */
export interface PrefetchedSiteFacts {
  /** Whose facts these are: they stand only for that member's own threads. */
  readonly userId: string;
  /**
   * The facts, or `failed` when the read failed (a full pool's acquire timeout, a lost
   * connection). A failed read is not tried again under the thread lock: the run start fails as
   * the in-lock read's failure did (`agent_unavailable`), after one wait, not two.
   */
  readonly facts: Promise<readonly SiteCredentialFact[] | "failed">;
}

/** Starts reading `userId`'s facts now; undefined without a reader. Never rejects. */
export function prefetchSiteFacts(
  read: SiteFactsReader | undefined,
  userId: string,
): PrefetchedSiteFacts | undefined {
  if (read === undefined) return undefined;
  const facts = new Promise<readonly SiteCredentialFact[]>((resolve) => resolve(read(userId)));
  return { userId, facts: facts.catch(() => "failed" as const) };
}

/**
 * The prefetched facts for a run of `thread`: only its owner's, and never for a skill eval's
 * thread (an eval reads no personal credentials, KOBE-325). Undefined: none apply, the resolver
 * reads them itself; `failed`: the read was made and failed.
 */
export async function prefetchedFactsFor(
  prefetched: PrefetchedSiteFacts | undefined,
  thread: { readonly ownerUserId: string; readonly skillEval?: boolean },
): Promise<readonly SiteCredentialFact[] | "failed" | undefined> {
  if (prefetched === undefined || prefetched.userId !== thread.ownerUserId) return undefined;
  if (thread.skillEval === true) return undefined;
  return prefetched.facts;
}
