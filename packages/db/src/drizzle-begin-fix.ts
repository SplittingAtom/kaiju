import { sql } from "drizzle-orm";
import { NodePgSession, NodePgTransaction } from "drizzle-orm/node-postgres";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import pg from "pg";

/**
 * KOBE-967: drizzle-orm 0.45's `NodePgSession.transaction` checks a connection out of the pool and
 * sends BEGIN before its try/finally, so a BEGIN that fails (the connection was ended by a
 * switchover a moment earlier, FATAL 57P01) never returns the connection: the pool slot is lost
 * for good, and enough of them exhaust the pool (every acquire then times out) and make
 * `pool.end()` hang. This replaces the method with the same steps, BEGIN inside the try; a
 * connection whose BEGIN, COMMIT or ROLLBACK failed is released as broken (closed, not reused).
 * Nested transactions (savepoints) are `NodePgTransaction.transaction` and unaffected.
 * `drizzle-begin-fix.test.ts` pins the behaviour and the drizzle-orm version it was checked
 * against ({@link CHECKED_DRIZZLE_VERSION}): re-check this patch when drizzle-orm changes.
 */

interface SessionInternals {
  readonly client: pg.Pool | pg.PoolClient | pg.Client;
  readonly dialect: unknown;
  readonly schema: unknown;
  readonly options: unknown;
}

type TxConfig = PgTransactionConfig;

/** The drizzle-orm release whose `NodePgSession.transaction` this replaces (KOBE-967). */
export const CHECKED_DRIZZLE_VERSION = "0.45.3";

const PATCHED = Symbol.for("kaiju.drizzle-begin-fix");

function isPool(client: unknown): client is pg.Pool {
  return (
    client instanceof pg.Pool ||
    (typeof client === "object" &&
      client !== null &&
      Object.getPrototypeOf(client).constructor.name.includes("Pool"))
  );
}

export function applyDrizzleBeginFix(): void {
  const proto = NodePgSession.prototype as unknown as Record<PropertyKey, unknown>;
  if (proto[PATCHED]) return;
  const original = proto.transaction as (...args: unknown[]) => Promise<unknown>;
  proto.transaction = async function transaction(
    this: SessionInternals,
    fn: (tx: unknown) => Promise<unknown>,
    config?: TxConfig,
  ): Promise<unknown> {
    if (!isPool(this.client)) return original.call(this, fn, config);
    const client = await this.client.connect();
    let broken: Error | undefined;
    try {
      const Session = NodePgSession as unknown as new (...a: unknown[]) => unknown;
      const Tx = NodePgTransaction as unknown as new (...a: unknown[]) => {
        execute(q: unknown): Promise<unknown>;
        getTransactionConfigSQL(c: TxConfig): unknown;
      };
      const session = new Session(client, this.dialect, this.schema, this.options);
      const tx = new Tx(this.dialect, session, this.schema);
      await tx.execute(
        sql`begin${config ? sql` ${tx.getTransactionConfigSQL(config)}` : undefined}`,
      );
      try {
        const result = await fn(tx);
        await tx.execute(sql`commit`);
        return result;
      } catch (error) {
        await tx.execute(sql`rollback`).catch((rollbackError: unknown) => {
          broken = asError(rollbackError);
          throw rollbackError;
        });
        throw error;
      }
    } catch (error) {
      broken ??= isConnectionError(error) ? asError(error) : undefined;
      throw error;
    } finally {
      client.release(broken);
    }
  };
  proto[PATCHED] = true;
}

function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/** A failure of the connection rather than of a statement: the client must not be reused. */
function isConnectionError(err: unknown): boolean {
  for (let e = err, i = 0; i < 8 && typeof e === "object" && e !== null; i++) {
    const code = (e as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      (code.startsWith("08") || code.startsWith("57P") || /^E[A-Z]+$/.test(code))
    )
      return true;
    if (
      e instanceof Error &&
      /^(Connection terminated|Client has encountered|Client was closed)/.test(e.message)
    )
      return true;
    if ((e as { name?: unknown }).name === "DatabaseConnectionLostError") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
