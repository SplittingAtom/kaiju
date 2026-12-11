import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { CHECKED_DRIZZLE_VERSION, applyDrizzleBeginFix } from "./drizzle-begin-fix.js";

/** Stands in for pg.Pool (drizzle recognises a pool by its constructor's name). */
class FakePool {
  readonly released: (Error | undefined | boolean)[] = [];
  constructor(private readonly fail: (text: string) => Error | undefined) {}
  connect() {
    const client = {
      query: vi.fn((q: string | { text: string }) => {
        const text = typeof q === "string" ? q : q.text;
        const err = this.fail(text);
        return err ? Promise.reject(err) : Promise.resolve({ rows: [], rowCount: 0, fields: [] });
      }),
      release: (err?: Error | boolean) => {
        this.released.push(err);
      },
    };
    return Promise.resolve(client);
  }
}

const lost = () =>
  Object.assign(new Error("terminating connection due to administrator command"), {
    code: "57P01",
  });

describe("drizzle transaction connection handling (KOBE-967)", () => {
  applyDrizzleBeginFix();

  it("was checked against the installed drizzle-orm: re-check the patch after an upgrade", () => {
    const require = createRequire(import.meta.url);
    // drizzle-orm does not export its package.json: read it next to its entry point.
    const dir = dirname(require.resolve("drizzle-orm"));
    const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      version: string;
    };
    expect(
      version,
      "drizzle-orm changed: compare NodePgSession.transaction with drizzle-begin-fix.ts, then update CHECKED_DRIZZLE_VERSION",
    ).toBe(CHECKED_DRIZZLE_VERSION);
  });

  it("releases as broken a connection lost with a network error (ECONNRESET) at BEGIN", async () => {
    const pool = new FakePool((text) =>
      /^begin/i.test(text)
        ? Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })
        : undefined,
    );
    const db = drizzle({ client: pool as never });
    await expect(db.transaction(async () => "never")).rejects.toThrow();
    expect(pool.released[0]).toBeInstanceOf(Error);
  });

  it("returns the connection, as broken, when BEGIN fails on a connection a switchover ended", async () => {
    const pool = new FakePool((text) => (/^begin/i.test(text) ? lost() : undefined));
    const db = drizzle({ client: pool as never });
    await expect(db.transaction(async () => "never")).rejects.toThrow();
    expect(pool.released).toHaveLength(1);
    expect(pool.released[0]).toBeInstanceOf(Error);
  });

  it("returns a healthy connection for reuse after a statement error", async () => {
    const pool = new FakePool((text) =>
      /boom/.test(text) ? Object.assign(new Error("dup"), { code: "23505" }) : undefined,
    );
    const db = drizzle({ client: pool as never });
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`select 'boom'`);
      }),
    ).rejects.toThrow();
    expect(pool.released).toEqual([undefined]);
  });

  it("commits and returns the result, releasing once", async () => {
    const pool = new FakePool(() => undefined);
    const db = drizzle({ client: pool as never });
    await expect(db.transaction(async () => 42)).resolves.toBe(42);
    expect(pool.released).toEqual([undefined]);
  });

  it("is installed once, whatever imports it", () => {
    applyDrizzleBeginFix();
    applyDrizzleBeginFix();
    const pool = new FakePool(() => undefined);
    return expect(drizzle({ client: pool as never }).transaction(async () => 1)).resolves.toBe(1);
  });
});
