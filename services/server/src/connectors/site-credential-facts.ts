import { type KaijuDb } from "@kaiju/db";
import { loadSiteCredentialFacts, type SiteCredentialFact } from "./site-credential-store.js";

/**
 * Where a team transaction gets a member's Site credential facts (KOBE-934). A user table is read
 * only in that member's own `withUser()` transaction, never inside `withTeam()`, so the run-start
 * resolver, the conversation's connector list, MCP Apps and Smart Starters (all inside a team
 * transaction) read them through this source: a separate transaction on the server's pool, set
 * once by `createServerDeps`. Unset (a unit test without server deps), no member has any.
 * No secret column is read.
 */
let source: KaijuDb | undefined;

export function useSiteCredentialFacts(db: KaijuDb | undefined): void {
  source = db;
}

export function siteCredentialFactsFor(userId: string): Promise<SiteCredentialFact[]> {
  return source ? loadSiteCredentialFacts(source, userId) : Promise.resolve([]);
}
