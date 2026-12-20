import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import {
  orbitEvals,
  siteAgents,
  siteAgentVersionChecks,
  siteAgentVersions,
  teamAgents,
  teamAgentVersionChecks,
  teamAgentVersions,
} from "./schema/index.js";
import { withTeam } from "./with-team.js";
import { pgCodeOf } from "./pg-errors.js";

/**
 * Orbit checks of agent versions (KOBE-1033, Agent builder 5.9, 6.1): the shape of each status,
 * the reason cap, one publish check per version, never changed, gone with the version; and the
 * new `orbit_evals` columns. Isolation: probe.db.test.
 */
let app: KaijuDatabase;
const admin = new pg.Client({ connectionString: inject("adminUrl") });
let teamA = "";
let alice = "";

beforeAll(async () => {
  await admin.connect();
  app = createDb(inject("appUrl"));
  teamA = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'Version checks')`, [
    teamA,
    `vc-${teamA.slice(0, 8)}`,
  ]);
  alice = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Alice', $2)`, [
    alice,
    `${alice}@vc.test`,
  ]);
});

afterAll(async () => {
  await app.close();
  await admin.end();
});

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (err === undefined) return undefined;
  return pgCodeOf(err) ?? String(err);
}

const inTeam = <T>(fn: Parameters<typeof withTeam<T>>[2]) => withTeam(app.db, teamA, fn);

const VERSION = {
  frontmatter: { name: "A" },
  prompt: "",
  toolManifest: {},
  draftRevision: 1,
};

async function teamVersion(): Promise<string> {
  const id = randomUUID();
  await inTeam(async (tx) => {
    await tx.insert(teamAgents).values({
      teamId: teamA,
      id,
      ownerUserId: alice,
      slug: `a-${id.slice(0, 8)}`,
      frontmatter: { name: "A" },
    });
    await tx.insert(teamAgentVersions).values({
      teamId: teamA,
      agentId: id,
      version: 1,
      ...VERSION,
      skillManifest: { skills: [] },
      publishedBy: alice,
    });
  });
  return id;
}

async function siteVersion(): Promise<string> {
  const id = randomUUID();
  await app.db.insert(siteAgents).values({
    id,
    scope: "personal",
    ownerUserId: alice,
    slug: `p-${id.slice(0, 8)}`,
    frontmatter: { name: "P" },
  });
  await app.db
    .insert(siteAgentVersions)
    .values({ agentId: id, version: 1, ...VERSION, publishedBy: alice });
  return id;
}

describe("team_agent_version_checks", () => {
  it("takes each status in its shape and refuses the others", async () => {
    const agentId = await teamVersion();
    const base = { teamId: teamA, agentId, version: 1, createdBy: alice };
    const insert = (values: Partial<typeof teamAgentVersionChecks.$inferInsert>) =>
      sqlState(
        inTeam((tx) =>
          tx.insert(teamAgentVersionChecks).values({
            ...base,
            status: "not_evaluated",
            basis: "assign",
            ...values,
          }),
        ),
      );
    // A pass names its eval, score and minimum.
    expect(await insert({ status: "passed" })).toBe("23514");
    expect(
      await insert({ status: "passed", evalId: randomUUID(), score: 85, minScore: 80 }),
    ).toBeUndefined();
    expect(await insert({ status: "passed", evalId: randomUUID(), score: 101, minScore: 80 })).toBe(
      "23514",
    );
    // An override names its admin and a reason of 1-500 characters; nothing else has a reason.
    expect(await insert({ status: "overridden", overrideBy: alice })).toBe("23514");
    expect(
      await insert({ status: "overridden", overrideBy: alice, overrideReason: "x".repeat(501) }),
    ).toBe("23514");
    expect(
      await insert({ status: "overridden", overrideBy: alice, overrideReason: "Reviewed by hand" }),
    ).toBeUndefined();
    expect(await insert({ overrideBy: alice, overrideReason: "no" })).toBe("23514");
    expect(await insert({ status: "refused" as never })).toBe("23514");
  });

  it("has one publish check per version, never changes, and names an existing version", async () => {
    const agentId = await teamVersion();
    const values = {
      teamId: teamA,
      agentId,
      version: 1,
      status: "not_evaluated" as const,
      createdBy: alice,
    };
    await inTeam((tx) => tx.insert(teamAgentVersionChecks).values(values));
    expect(await sqlState(inTeam((tx) => tx.insert(teamAgentVersionChecks).values(values)))).toBe(
      "23505",
    );
    expect(
      await sqlState(
        inTeam((tx) =>
          tx
            .update(teamAgentVersionChecks)
            .set({ status: "overridden" })
            .where(eq(teamAgentVersionChecks.agentId, agentId)),
        ),
      ),
    ).toBe("55000");
    // A check of a version that does not exist is refused.
    expect(
      await sqlState(
        inTeam((tx) => tx.insert(teamAgentVersionChecks).values({ ...values, version: 2 })),
      ),
    ).toBe("23503");
  });
});

describe("site_agent_version_checks", () => {
  it("is append-only for the app role and refuses UPDATE for anyone", async () => {
    const agentId = await siteVersion();
    await app.db
      .insert(siteAgentVersionChecks)
      .values({ agentId, version: 1, status: "not_evaluated", createdBy: alice });
    expect(
      await sqlState(
        app.db
          .update(siteAgentVersionChecks)
          .set({ widened: true })
          .where(eq(siteAgentVersionChecks.agentId, agentId)),
      ),
    ).toBe("42501");
    expect(
      await sqlState(
        admin.query(`UPDATE site_agent_version_checks SET widened = true WHERE agent_id = $1`, [
          agentId,
        ]),
      ),
    ).toBe("55000");
  });
});

describe("orbit_evals (KOBE-1033 columns)", () => {
  it("bounds the minimum and ties an assign eval to the version it checks", async () => {
    const team = randomUUID();
    await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'Evals')`, [
      team,
      `ev-${team.slice(0, 8)}`,
    ]);
    const base = {
      teamId: team,
      agentId: randomUUID(),
      agentScope: "personal" as const,
      agentSlug: "p",
      requestedBy: alice,
      draftRevision: 1,
      definition: {},
      model: "m/x",
      threshold: 1,
      status: "errored" as const,
      error: "x",
      finishedAt: new Date(),
    };
    const insert = (values: Partial<typeof orbitEvals.$inferInsert>) =>
      sqlState(
        withTeam(app.db, team, (tx) => tx.insert(orbitEvals).values({ ...base, ...values })),
      );
    expect(await insert({ minScore: 80 })).toBeUndefined();
    expect(await insert({ minScore: 101 })).toBe("23514");
    expect(await insert({ requestedFor: "assign" })).toBe("23514");
    expect(await insert({ requestedFor: "assign", checksVersion: 2 })).toBeUndefined();
    expect(await insert({ checksVersion: 2 })).toBe("23514");
    const [row] = await withTeam(app.db, team, (tx) =>
      tx.execute<{ requested_for: string; widened: boolean }>(
        sql`SELECT requested_for, widened FROM orbit_evals WHERE min_score = 80`,
      ),
    ).then((r) => r.rows);
    expect(row).toEqual({ requested_for: "publish", widened: false });
  });
});
