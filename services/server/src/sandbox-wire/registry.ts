import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { SandboxBus } from "./bus.js";
import { sandboxKey } from "./slots.js";
import type { SandboxTarget } from "./types.js";

/** What the registry needs from a connection. */
export interface RegisteredConnection {
  readonly id: string;
  readonly target: SandboxTarget;
  readonly sandboxId: string;
  close(reason: "replaced" | "unauthorized" | "hibernating" | "internal", message: string): void;
  /** Re-check liveness, account and membership now (closes when no longer allowed). */
  revalidate(): void;
  /** Deliver pending commands now (a hint or a resync arrived). */
  pokeCommands(): void;
  /** The member moved files (KOBE-304): tell an agent that replays moves to do it now. */
  workspaceMoved(): void;
  /** Refresh in the Files panel (KOBE-599): ask the agent to push now, answering `requestId`. */
  workspaceSyncNow(requestId: string, projectId?: string): void;
}

const key = sandboxKey;

interface Entry {
  readonly conn: RegisteredConnection;
  readonly generation: number;
}

/**
 * Connections held by this replica, and their rows in `sandbox_connections` (the cross-replica
 * record). One connection per (team, user) sandbox: registering a new one replaces the old one
 * wherever it lives (locally closed with `replaced`, remotely via a `kick` hint).
 */
export class ConnectionRegistry {
  readonly #db: KaijuDb;
  readonly #bus: SandboxBus;
  readonly #replicaId: string;
  readonly #byId = new Map<string, Entry>();
  readonly #bySandbox = new Map<string, Entry>();
  #generation = 0;

  constructor(db: KaijuDb, bus: SandboxBus, replicaId: string) {
    this.#db = db;
    this.#bus = bus;
    this.#replicaId = replicaId;
  }

  get size(): number {
    return this.#byId.size;
  }

  get(connectionId: string): RegisteredConnection | undefined {
    return this.#byId.get(connectionId)?.conn;
  }

  all(): RegisteredConnection[] {
    return [...this.#byId.values()].map((e) => e.conn);
  }

  /**
   * Makes `conn` the sandbox's live connection (after a valid `hello`). Returns "replaced" when a
   * newer connection of the same sandbox registered meanwhile (the caller closes itself as
   * replaced), "hibernating" when the sandbox was hibernated (KOBE-25: a pod on its way out must
   * not take commands; the hibernator holds the `sandboxes` row lock while deciding, so this read
   * is ordered against it). The row lock orders concurrent registrations; whoever registers later
   * wins everywhere.
   */
  async register(conn: RegisteredConnection): Promise<"registered" | "replaced" | "hibernating"> {
    const { teamId, userId } = conn.target;
    const outcome = await withTeam(this.#db, teamId, async (tx) => {
      if (conn.target.evalThreadId !== undefined) return this.#registerEval(tx, conn);
      // A live sandbox the lifecycle has no row for yet (created before KOBE-25, or by an
      // operator tool) is adopted here, so the idle policy covers it from its first connection.
      await tx.execute(sql`
        INSERT INTO sandboxes (team_id, user_id, sandbox_id, state)
        VALUES (${teamId}, ${userId}, ${conn.sandboxId}, 'running')
        ON CONFLICT (team_id, user_id) DO NOTHING`);
      const lifecycle = await tx.execute<{ state: string }>(sql`
        SELECT state FROM sandboxes WHERE team_id = ${teamId} AND user_id = ${userId} FOR SHARE`);
      if (lifecycle.rows[0]?.state === "hibernated") return "hibernating" as const;
      // Insert first: a concurrent first registration waits on the key, then sees the row below.
      const inserted = await tx.execute(sql`
        INSERT INTO sandbox_connections
          (team_id, user_id, sandbox_id, connection_id, replica_id, connected_at, last_seen_at)
        VALUES (${teamId}, ${userId}, ${conn.sandboxId}, ${conn.id}, ${this.#replicaId}, now(), now())
        ON CONFLICT (team_id, user_id) DO NOTHING`);
      if (inserted.rowCount === 1) return { previous: undefined, generation: ++this.#generation };
      const old = await tx.execute<{ connection_id: string; closed_at: Date | null }>(sql`
        SELECT connection_id, closed_at FROM sandbox_connections
         WHERE team_id = ${teamId} AND user_id = ${userId} FOR UPDATE`);
      // Holding the row lock: the order of this increment is the commit order on this replica.
      const gen = ++this.#generation;
      await tx.execute(sql`
        UPDATE sandbox_connections
           SET sandbox_id = ${conn.sandboxId}, connection_id = ${conn.id},
               replica_id = ${this.#replicaId}, connected_at = now(), last_seen_at = now(),
               closed_at = NULL
         WHERE team_id = ${teamId} AND user_id = ${userId}`);
      const row = old.rows[0];
      if (row && row.closed_at === null && row.connection_id !== conn.id) {
        await this.#bus.notifyInTx(tx, { kind: "kick", id: row.connection_id });
        return { previous: row.connection_id, generation: gen };
      }
      return { previous: undefined, generation: gen };
    });
    if (outcome === "hibernating") return outcome;
    const { previous, generation } = outcome;
    const local = this.#bySandbox.get(key(conn.target));
    if (local && local.generation > generation) return "replaced"; // a later registration won
    this.#byId.set(conn.id, { conn, generation });
    this.#bySandbox.set(key(conn.target), { conn, generation });
    if (local && local.conn !== conn)
      local.conn.close("replaced", "a newer connection of this sandbox");
    if (previous && previous !== local?.conn.id) {
      this.#byId.get(previous)?.conn.close("replaced", "replaced");
    }
    return "registered";
  }

  /** Forgets `conn` here and marks its row closed (if it is still the sandbox's connection). */
  async unregister(conn: RegisteredConnection): Promise<void> {
    this.#byId.delete(conn.id);
    if (this.#bySandbox.get(key(conn.target))?.conn === conn)
      this.#bySandbox.delete(key(conn.target));
    await withTeam(this.#db, conn.target.teamId, (tx) =>
      tx.execute(sql`
        UPDATE ${connectionTable(conn.target)} SET closed_at = now()
         WHERE ${connectionKey(conn.target)}
           AND connection_id = ${conn.id} AND closed_at IS NULL`),
    );
  }

  /** Heartbeat of the row; false when the row no longer names this connection (replaced). */
  async touch(conn: RegisteredConnection): Promise<boolean> {
    const res = await withTeam(this.#db, conn.target.teamId, (tx) =>
      tx.execute(sql`
        UPDATE ${connectionTable(conn.target)} SET last_seen_at = now()
         WHERE ${connectionKey(conn.target)}
           AND connection_id = ${conn.id} AND closed_at IS NULL`),
    );
    return res.rowCount === 1;
  }

  /**
   * An eval sandbox's connection (KOBE-325): its own row keyed by its thread, never the member's
   * `sandbox_connections` row, and no `sandboxes` lifecycle (it never hibernates). A reconnect of
   * the same sandbox replaces the old connection as for a member's.
   */
  async #registerEval(
    tx: KaijuTx,
    conn: RegisteredConnection,
  ): Promise<{ previous: string | undefined; generation: number }> {
    const { teamId, userId, evalThreadId } = conn.target;
    const inserted = await tx.execute(sql`
      INSERT INTO sandbox_eval_connections
        (team_id, thread_id, user_id, sandbox_id, connection_id, replica_id, connected_at, last_seen_at)
      VALUES (${teamId}, ${evalThreadId}, ${userId}, ${conn.sandboxId}, ${conn.id},
              ${this.#replicaId}, now(), now())
      ON CONFLICT (team_id, thread_id) DO NOTHING`);
    if (inserted.rowCount === 1) return { previous: undefined, generation: ++this.#generation };
    const old = await tx.execute<{ connection_id: string; closed_at: Date | null }>(sql`
      SELECT connection_id, closed_at FROM sandbox_eval_connections
       WHERE team_id = ${teamId} AND thread_id = ${evalThreadId} FOR UPDATE`);
    const gen = ++this.#generation;
    await tx.execute(sql`
      UPDATE sandbox_eval_connections
         SET sandbox_id = ${conn.sandboxId}, connection_id = ${conn.id},
             replica_id = ${this.#replicaId}, connected_at = now(), last_seen_at = now(),
             closed_at = NULL
       WHERE team_id = ${teamId} AND thread_id = ${evalThreadId} AND user_id = ${userId}`);
    const row = old.rows[0];
    if (row && row.closed_at === null && row.connection_id !== conn.id) {
      await this.#bus.notifyInTx(tx, { kind: "kick", id: row.connection_id });
      return { previous: row.connection_id, generation: gen };
    }
    return { previous: undefined, generation: gen };
  }

  /** Every connection of a user on this replica (deactivation). */
  forUser(userId: string): RegisteredConnection[] {
    return this.all().filter((c) => c.target.userId === userId);
  }
}

/** The table holding a sandbox's connection row (KOBE-325: eval sandboxes have their own). */
const connectionTable = (t: SandboxTarget) =>
  t.evalThreadId === undefined
    ? sql.raw("sandbox_connections")
    : sql.raw("sandbox_eval_connections");

/** That row's key. */
const connectionKey = (t: SandboxTarget) =>
  t.evalThreadId === undefined
    ? sql`team_id = ${t.teamId} AND user_id = ${t.userId}`
    : sql`team_id = ${t.teamId} AND thread_id = ${t.evalThreadId} AND user_id = ${t.userId}`;
