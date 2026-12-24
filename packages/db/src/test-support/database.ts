import { randomBytes } from "node:crypto";
import pg from "pg";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "../migrate.js";
import { quickSetupRoleFor } from "../roles.js";
import { laneServerUrl, laneSuffix, resolveTestLane } from "./lane.js";
import { assertAllMigrationsApplied, assertJournalExtendsBase } from "./upgrade.js";

export { migrationsBefore } from "./upgrade.js";
export { attachPoolErrorLogger, type PoolErrorLog } from "./pool-errors.js";
export { dropTestLane, listTestLanes, prepareTestLane, resolveTestLane } from "./lane.js";
export { lockWaiters, waitForLockWaiters, type LockQueryable } from "./lock-wait.js";

/** Random suffix for throwaway database and role names, ending in this run's lane if any. */
export function testNameSuffix(): string {
  return laneSuffix(randomBytes(4).toString("hex"), resolveTestLane());
}

/** How long `dropDatabase` lets the database's own sessions finish closing before forcing. */
const DROP_GRACE_MS = 5_000;
const DROP_POLL_MS = 25;

/**
 * Drops a throwaway database WITH (FORCE), after giving its sessions up to `graceMs` to end
 * (KOBE-507). A pool's `end()` resolves before its clients' sockets close, so a test that closes
 * its pool and drops at once would otherwise terminate a still-closing backend: Postgres sends
 * FATAL 57P01 to that client, which surfaces as an unhandled error. Only sessions of `dbName` are
 * waited for or terminated.
 */
export async function dropDatabase(
  admin: pg.Client,
  dbName: string,
  graceMs = DROP_GRACE_MS,
): Promise<void> {
  const deadline = Date.now() + graceMs;
  for (;;) {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    const remaining = rows[0]?.n ?? 0;
    if (remaining === 0) break;
    if (Date.now() >= deadline) {
      console.warn(
        `dropping test database ${dbName} WITH (FORCE): ${remaining} session(s) still open after ${graceMs} ms (leaked client?)`,
      );
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, DROP_POLL_MS));
  }
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
}

export interface TestDatabase {
  /** Superuser URL to the throwaway database (tests only). */
  readonly adminUrl: string;
  readonly ownerUrl: string;
  readonly ownerRole: string;
  readonly appUrl: string;
  readonly appRole: string;
  drop(): Promise<void>;
}

export interface TestDatabaseOptions {
  /**
   * Migrate with this folder only (e.g. `migrationsBefore()`: a site of an older release),
   * ignoring KAIJU_TEST_BASE_MIGRATIONS.
   */
  readonly migrationsFolder?: string;
  /**
   * Enable pgvector as the superuser before migrating, when the server has it (KOBE-409), as an
   * operator or the CloudNativePG bootstrap would. Default true; false gives a database where the
   * migration role finds the extension available but not enabled (vector columns skipped).
   */
  readonly vector?: boolean;
}

/** Whether the test server has pgvector installed (vector tests skip with a reason otherwise). */
export async function serverHasPgvector(serverUrl: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: serverUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`,
    );
    return rows.length > 0;
  } finally {
    await client.end();
  }
}

/**
 * Creates a throwaway database with a separate owner role (runs migrations) and app role
 * (NOSUPERUSER NOBYPASSRLS, owns nothing), migrated from scratch, or, when
 * KAIJU_TEST_BASE_MIGRATIONS names a base branch's migrations folder, upgraded from it. `serverUrl` is a superuser URL
 * to a Postgres 17 server, used only to create and drop the database and roles.
 */
export async function createTestDatabase(
  serverUrl: string,
  options: TestDatabaseOptions = {},
): Promise<TestDatabase> {
  const suffix = testNameSuffix();
  const dbName = `kaiju_test_${suffix}`;
  const ownerRole = `kaiju_owner_${suffix}`;
  const appRole = `kaiju_app_${suffix}`;
  const quickSetupRole = quickSetupRoleFor(appRole);
  const password = randomBytes(16).toString("hex");
  const urlFor = (user: string): string => {
    const url = new URL(serverUrl);
    url.username = user;
    url.password = password;
    url.pathname = `/${dbName}`;
    return url.toString();
  };

  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const drop = async (): Promise<void> => {
    await dropDatabase(admin, dbName);
    await admin.query(`DROP ROLE IF EXISTS ${appRole}`);
    await admin.query(`DROP ROLE IF EXISTS ${quickSetupRole}`);
    await admin.query(`DROP ROLE IF EXISTS ${ownerRole}`);
    await admin.end();
  };

  try {
    await admin.query(
      `CREATE ROLE ${ownerRole} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`,
    );
    await admin.query(
      `CREATE ROLE ${appRole} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`,
    );
    // The QuickSetup role (KOBE-1092), created as an operator would (the chart's CloudNativePG
    // roles, docs/install.md): the migration runner grants it its tables.
    await admin.query(`CREATE ROLE ${quickSetupRole} NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT`);
    await admin.query(`GRANT ${quickSetupRole} TO ${appRole} WITH INHERIT FALSE, SET TRUE`);
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${ownerRole}`);
    if (options.vector !== false) await enablePgvector(serverUrl, dbName);
    const baseFolder = process.env.KAIJU_TEST_BASE_MIGRATIONS;
    if (options.migrationsFolder) {
      await runMigrations({
        databaseUrl: urlFor(ownerRole),
        appRole,
        migrationsFolder: options.migrationsFolder,
      });
    } else if (baseFolder) {
      // Upgrade path (KOBE-69): the base branch's migrations first, then this branch's on top,
      // through the same runner the chart's migration Job uses.
      assertJournalExtendsBase(baseFolder, DEFAULT_MIGRATIONS_FOLDER);
      await runMigrations({
        databaseUrl: urlFor(ownerRole),
        appRole,
        migrationsFolder: baseFolder,
      });
      await runMigrations({ databaseUrl: urlFor(ownerRole), appRole });
      await assertAllMigrationsApplied(urlFor(ownerRole), DEFAULT_MIGRATIONS_FOLDER);
    } else {
      await runMigrations({ databaseUrl: urlFor(ownerRole), appRole });
    }
  } catch (err) {
    await drop();
    throw err;
  }

  const adminUrl = new URL(serverUrl);
  adminUrl.pathname = `/${dbName}`;
  return {
    adminUrl: adminUrl.toString(),
    ownerUrl: urlFor(ownerRole),
    ownerRole,
    appUrl: urlFor(appRole),
    appRole,
    drop,
  };
}

/** Superuser `CREATE EXTENSION vector` in the new database, when the server has pgvector. */
async function enablePgvector(serverUrl: string, dbName: string): Promise<void> {
  const url = new URL(serverUrl);
  url.pathname = `/${dbName}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`,
    );
    if (rows.length > 0) await client.query(`CREATE EXTENSION IF NOT EXISTS vector SCHEMA public`);
  } finally {
    await client.end();
  }
}

/**
 * Reads KAIJU_TEST_DATABASE_URL or fails with an explanation (db tests never silently skip). With a
 * test lane (KOBE-482) the URL points at the lane's maintenance database, which the suite's global
 * setup created (`prepareTestLane`).
 */
export function testServerUrl(): string {
  const url = process.env.KAIJU_TEST_DATABASE_URL;
  if (!url && process.env.KOBE_TEST_DATABASE_URL) {
    // KOBE-748: renamed; say so rather than leave the old name to look ignored.
    throw new Error("KOBE_TEST_DATABASE_URL was renamed: set KAIJU_TEST_DATABASE_URL instead.");
  }
  if (!url) {
    throw new Error(
      "KAIJU_TEST_DATABASE_URL is required for db tests: a superuser URL to a Postgres 17 server " +
        "(used only to create and drop a throwaway database and roles).",
    );
  }
  return laneServerUrl(url, resolveTestLane());
}

export interface BackdatedAuditRow {
  readonly hours: number;
  readonly actorId?: string | null;
  readonly teamId?: string | null;
  readonly ip?: string;
  readonly userAgent?: string;
}

/**
 * Tests only: appends an `auth.sign_out` audit row as if recorded `hours` ago, with an IP and user
 * agent (KOBE-17 erasure tests). Built at the head of the chain by a superuser with the database's
 * own functions (triggers skipped for this transaction), so the chain stays valid. Returns its seq.
 */
export async function appendBackdatedAuditRow(
  superuser: string | pg.Client,
  row: BackdatedAuditRow,
): Promise<number> {
  const own = typeof superuser === "string";
  const client = own ? new pg.Client({ connectionString: superuser }) : superuser;
  if (own) await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('kobe.audit_log', 0))`);
    const { rows } = await client.query<{ seq: string }>(
      `INSERT INTO audit_log (seq, at, team_id, actor_kind, actor_id, action, target, ip, user_agent,
                              prev_hash, hash_version, pii_salt, pii_commitment)
       SELECT coalesce(h.seq, 0) + 1, now() - make_interval(hours => $1), $2, 'user', $3,
              'auth.sign_out', '{}', $4, $5, coalesce(h.hash, repeat('0', 64)), 2,
              replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
              repeat('0', 64)
       FROM (SELECT 1) one
       LEFT JOIN (SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1) h ON true
       RETURNING seq::text`,
      [
        row.hours,
        row.teamId ?? null,
        row.actorId ?? null,
        row.ip ?? "203.0.113.7",
        row.userAgent ?? "test agent",
      ],
    );
    const seq = Number(rows[0]?.seq);
    await client.query(
      `UPDATE audit_log a SET pii_commitment = audit_log_digest(audit_log_pii_canonical(a)) WHERE seq = $1`,
      [seq],
    );
    await client.query(
      `UPDATE audit_log a SET hash = audit_log_digest(audit_log_canonical(a)) WHERE seq = $1`,
      [seq],
    );
    await client.query("COMMIT");
    return seq;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    if (own) await client.end();
  }
}
