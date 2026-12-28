import { describe, expect, it } from "vitest";
import type { ServerDepsOptions } from "../deps-options.js";
import { SITE_FACTS_POOL_MAX, SITE_FACTS_POOL_MIN } from "../startup/db-budget.js";
import { createDatabases } from "./databases.js";

describe("the Site facts pool (KOBE-1152)", () => {
  it("keeps a connection open between sends, inside its budget", async () => {
    // No connection is opened until a query: building the pools needs no database.
    const dbs = createDatabases({
      databaseUrl: "postgres://kaiju@127.0.0.1:1/none",
    } as ServerDepsOptions);
    try {
      const options = (
        dbs.siteFactsDatabase.pool as unknown as { options: Record<string, unknown> }
      ).options;
      // A send's run start reads the facts; with min 0 the pool closed its idle connection after
      // 10 s, so every send on a quiet install paid a new Postgres session (KOBE-1152).
      expect(options.min).toBe(SITE_FACTS_POOL_MIN);
      expect(SITE_FACTS_POOL_MIN).toBeGreaterThanOrEqual(1);
      expect(SITE_FACTS_POOL_MIN).toBeLessThanOrEqual(SITE_FACTS_POOL_MAX);
      expect(options.max).toBe(SITE_FACTS_POOL_MAX);
    } finally {
      await dbs.siteFactsDatabase.close();
      await dbs.database.close();
    }
  });
});
