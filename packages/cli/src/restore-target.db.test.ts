import { MIGRATION_LOCK_KEY, STARTUP_SEEDED_ROWS } from "@kaiju/db";
import { testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { listImmediateForeignKeys, listTables, listUserTriggers, readJournal } from "./catalog.js";
import { restorePrelude, type RestorePlan } from "./restore-sql.js";
import { freshTarget, serverStarted, sql } from "./testing/fixtures.js";

/**
 * The restore's target checks (KOBE-422) on a real Postgres, without pg_dump: the prelude the
 * restore sends first runs against a fresh target, then rolls back. A site whose server started
 * holds only startup-seeded rows (`@kaiju/db` STARTUP_SEEDED_ROWS): accepted, and those rows are
 * gone before the backup's load. Any other row is real data: refused.
 */
const server = testServerUrl();
const created: TestDatabase[] = [];

afterAll(async () => {
  for (const db of created) await db.drop();
});

async function started(): Promise<TestDatabase> {
  const db = await freshTarget(server);
  created.push(db);
  await serverStarted(db.adminUrl);
  return db;
}

/** Runs the prelude as the owner; returns the startup-seeded tables' row counts inside it. */
async function prelude(db: TestDatabase): Promise<Record<string, number | string>> {
  const client = new pg.Client({ connectionString: db.ownerUrl });
  await client.connect();
  try {
    const tables = await listTables(client);
    const plan: RestorePlan = {
      lockKey: MIGRATION_LOCK_KEY,
      migrations: await readJournal(client),
      lockTables: tables.map((t) => t.name),
      loadTables: tables.filter((t) => t.name !== "jwks").map((t) => ({ name: t.name, rows: 0 })),
      forcedRls: tables.filter((t) => t.forcedRls).map((t) => t.name),
      userTriggers: await listUserTriggers(client),
      immediateForeignKeys: await listImmediateForeignKeys(client),
    };
    await client.query(restorePrelude(plan));
    const counts: Record<string, number | string> = {};
    const replaced = await client.query<{ v: string | null }>(
      "SELECT current_setting('kobe.restore.replaced_audit', true) AS v",
    );
    counts.replacedAudit = replaced.rows[0]?.v ?? "";
    for (const name of Object.keys(STARTUP_SEEDED_ROWS)) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public."${name}"`,
      );
      counts[name] = rows[0]?.n ?? -1;
    }
    return counts;
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

/** What the server's start writes with the chart's branding values set (KOBE-503). */
const BRANDING_SEED = `
  INSERT INTO site_settings (key, value) VALUES ('branding.app_name', 'Acme Assist'),
    ('branding.theme', '{"preset":"forest"}');
  INSERT INTO audit_log (actor_kind, action, target) VALUES
    ('system', 'site.branding.updated', '{"setting":"app_name","value":"Acme Assist"}'),
    ('system', 'site.branding.updated', '{"setting":"theme","value":"theme:forest"}');`;

/** What the server's start writes for a provider in `auth.sso.providers` (KOBE-626). */
const HELM_SSO_SEED = `
  INSERT INTO sso_providers (id, slug, display_name, kind, issuer, client_id, tenant_id,
    subject_claim, access_claim, managed_by, enabled)
  VALUES ('00000000-0000-4000-8000-0000000005a1', 'entra', 'Contoso', 'entra',
    'https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/v2.0', 'kaiju-app',
    '11111111-2222-4333-8444-555555555555', 'oid', 'roles', 'helm', true);
  INSERT INTO audit_log (actor_kind, action, target) VALUES
    ('system', 'identity.sso.provider.created',
     '{"providerId":"00000000-0000-4000-8000-0000000005a1","slug":"entra","kind":"entra"}'),
    ('system', 'identity.sso.provider.enabled',
     '{"providerId":"00000000-0000-4000-8000-0000000005a1","slug":"entra"}');`;

/** What the first Skills Repo check of a fresh install writes (KOBE-1188). */
const SKILL_REPO_CHECK = `
  INSERT INTO skill_repo_entries (repo_id, name, state, commit)
    SELECT id, 'docx', 'gone', repeat('a', 40) FROM skill_repos;
  INSERT INTO audit_log (actor_kind, action, target)
    SELECT 'system', 'skill.repo.check_failed',
           jsonb_build_object('repoId', id, 'host', 'github.com', 'error', 'host_not_allowed')
      FROM skill_repos;`;

describe("kaiju restore's target check on a started site (KOBE-422)", () => {
  it("accepts what the first Skills Repo check wrote (KOBE-1188)", async () => {
    const db = await started();
    await sql(db.adminUrl, SKILL_REPO_CHECK);
    expect((await prelude(db)).skill_repo_entries).toBe(0);
  });

  it("accepts the rows the server's start wrote and replaces them before the load", async () => {
    const db = await started();
    const [head] = await sql<{ hash: string }>(
      db.adminUrl,
      "SELECT hash FROM audit_log WHERE seq = 2",
    );
    expect(await prelude(db)).toEqual({
      site_agents: 0,
      site_agent_versions: 0,
      audit_log: 0,
      site_settings: 0,
      // Kaiju's catalog skills and the jobs they start (KOBE-317): none in this fixture.
      registry_skills: 0,
      registry_versions: 0,
      registry_skill_tags: 0,
      skill_default_syncs: 0,
      team_skill_installs: 0,
      skill_repo_entries: 0,
      skill_rescan_runs: 0,
      // The catalog usage job's snapshot of the last closed window (KOBE-339): replaced too.
      skill_usage_snapshots: 0,
      // The built-in kaiju connector row (KOBE-618): replaced before the load like the others.
      connectors: 0,
      // The chart's SSO providers (KOBE-626): none in this fixture.
      sso_providers: 0,
      // The System health runner's record and the job passes (KOBE-928): replaced too.
      system_health_latest: 0,
      system_health_transitions: 0,
      system_job_runs: 0,
      // The replaced chain's head and size, for the restore's event (KOBE-422).
      replacedAudit: `2:${head?.hash ?? ""}:2`,
    });
    // Rolled back: the started site is as it was.
    expect(await sql(db.adminUrl, "SELECT slug FROM site_agents")).toEqual([{ slug: "kaiju" }]);
    expect(await sql(db.adminUrl, "SELECT count(*)::int AS n FROM audit_log")).toEqual([{ n: 2 }]);
    expect(await sql(db.adminUrl, "SELECT count(*)::int AS n FROM skill_usage_snapshots")).toEqual([
      { n: 1 },
    ]);
  });

  it("accepts the chart's branding defaults seeded at start (KOBE-503) and replaces them", async () => {
    const db = await started();
    await sql(db.adminUrl, BRANDING_SEED);
    const counts = await prelude(db);
    expect(counts).toMatchObject({ site_settings: 0, audit_log: 0 });
    expect(await sql(db.adminUrl, "SELECT count(*)::int AS n FROM audit_log")).toEqual([{ n: 4 }]);
  });

  it("accepts the chart's SSO providers upserted at start (KOBE-626) and replaces them", async () => {
    const db = await started();
    await sql(db.adminUrl, HELM_SSO_SEED);
    expect(await prelude(db)).toMatchObject({ sso_providers: 0, audit_log: 0 });
    expect(await sql(db.adminUrl, "SELECT count(*)::int AS n FROM sso_providers")).toEqual([
      { n: 1 },
    ]);
  });

  it("refuses a Site console SSO provider (KOBE-626)", async () => {
    const db = await started();
    await sql(
      db.adminUrl,
      `INSERT INTO sso_providers (slug, display_name, kind, issuer, client_id, client_secret_sealed,
         client_secret_key_id, subject_claim, access_claim, managed_by)
       VALUES ('okta', 'Okta', 'oidc', 'https://idp.example.com', 'kaiju', 'e1.k.sealed', 'k',
         'sub', 'roles', 'console')`,
    );
    await expect(prelude(db)).rejects.toThrow(
      /already has data in:.*\bsso_providers\b.*restore only into a freshly installed/,
    );
  });

  it("refuses a branding setting an admin changed after the seed (KOBE-503)", async () => {
    const db = await started();
    await sql(
      db.adminUrl,
      `${BRANDING_SEED}
       UPDATE site_settings SET value = 'Admin Choice' WHERE key = 'branding.app_name';
       INSERT INTO audit_log (actor_kind, actor_id, action, target) VALUES ('user',
         '00000000-0000-4000-8000-0000000000c1', 'site.branding.updated',
         '{"setting":"app_name","value":"Admin Choice"}')`,
    );
    await expect(prelude(db)).rejects.toThrow(
      /already has data in:.*\bsite_settings\b.*restore only into a freshly installed/,
    );
  });

  it("refuses a branding row re-seeded after an admin's reset (KOBE-503)", async () => {
    const db = await started();
    // An admin set the name, then reset it: the reset re-seeded the chart's value as the system,
    // so the row equals a seed's, but a person's event for the setting marks a configured site.
    await sql(
      db.adminUrl,
      `${BRANDING_SEED}
       INSERT INTO audit_log (actor_kind, actor_id, action, target) VALUES
         ('user', '00000000-0000-4000-8000-0000000000c2', 'site.branding.updated',
          '{"setting":"app_name","value":"Admin Choice"}'),
         ('user', '00000000-0000-4000-8000-0000000000c2', 'site.branding.updated',
          '{"setting":"app_name","value":"Kaiju"}'),
         ('system', NULL, 'site.branding.updated', '{"setting":"app_name","value":"Acme Assist"}')`,
    );
    await expect(prelude(db)).rejects.toThrow(
      /already has data in:.*\bsite_settings\b.*restore only into a freshly installed/,
    );
  });

  it.each([
    ["users", "INSERT INTO users (name, email) VALUES ('Ann', 'ann@example.com')"],
    [
      "site_agents",
      `INSERT INTO users (id, name, email) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Ann', 'a@example.com');
       INSERT INTO site_agents (scope, owner_user_id, slug, frontmatter)
         VALUES ('personal', '00000000-0000-4000-8000-0000000000a1', 'mine', '{"name":"Mine"}')`,
    ],
    [
      // A gallery agent a site admin customized (KOBE-494): their edit, not a start-up seed.
      "site_agents",
      `INSERT INTO users (id, name, email) VALUES ('00000000-0000-4000-8000-0000000000a2', 'Ann', 'c@example.com');
       UPDATE site_agents SET customized_at = now(),
         customized_by = '00000000-0000-4000-8000-0000000000a2',
         customized_from_generation = coalesce(gallery_generation, 1)
         WHERE gallery_key = 'kaiju'`,
    ],
    [
      "audit_log",
      `INSERT INTO audit_log (actor_kind, action, target)
         VALUES ('system', 'platform.isolation.changed', '{"from":"verified","to":"missing"}')`,
    ],
    ["site_settings", "INSERT INTO site_settings (key, value) VALUES ('require_2fa', 'true')"],
    [
      // The Default sync's system event for a skill that is not Kaiju's (a site admin's job).
      "audit_log",
      `INSERT INTO audit_log (actor_kind, action, target)
         VALUES ('system', 'skill.default.synced', '{"skillId":"00000000-0000-4000-8000-0000000000b1"}')`,
    ],
  ])("still refuses a started site with real data in %s", async (table, insert) => {
    const db = await started();
    await sql(db.adminUrl, insert);
    await expect(prelude(db)).rejects.toThrow(
      new RegExp(`already has data in:.*\\b${table}\\b.*restore only into a freshly installed`),
    );
  });
});
