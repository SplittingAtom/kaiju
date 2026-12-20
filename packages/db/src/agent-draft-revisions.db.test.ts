import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import {
  siteAgentDraftBlobs,
  siteAgentDraftHeldChanges,
  siteAgentDraftRevisions,
  siteAgents,
  teamAgentDraftBlobs,
  teamAgentDraftHeldChanges,
  teamAgentDraftRevisions,
  teamAgents,
} from "./schema/index.js";
import { withTeam } from "./with-team.js";
import { pgCodeOf } from "./pg-errors.js";

/**
 * Agent draft revisions, prompt texts and held changes (KOBE-1030, Agent builder 5.2, 6.1): the
 * checks on author, summary, fields and memory; a revision that never changes but for a squash;
 * prompt texts written once, by hash; held changes by field and kind, a widening only from an
 * agent's run with the classifier's answer; all gone with their agent, in both tenancies.
 * Isolation: probe.db.test; policies: catalog.db.test.
 */
let app: KaijuDatabase;
const admin = new pg.Client({ connectionString: inject("adminUrl") });
let teamA = "";
let alice = "";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

beforeAll(async () => {
  await admin.connect();
  app = createDb(inject("appUrl"));
  teamA = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'Agent drafts')`, [
    teamA,
    `ad-${teamA.slice(0, 8)}`,
  ]);
  alice = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Alice', $2)`, [
    alice,
    `${alice}@ad.test`,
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

async function teamAgent(): Promise<string> {
  const id = randomUUID();
  await inTeam(async (tx) => {
    await tx.insert(teamAgents).values({
      teamId: teamA,
      id,
      ownerUserId: alice,
      slug: `a-${id.slice(0, 8)}`,
      frontmatter: { name: "A" },
    });
    await tx
      .insert(teamAgentDraftBlobs)
      .values({ teamId: teamA, agentId: id, sha256: sha("v1"), textContent: "v1", size: 2 });
  });
  return id;
}

async function personalAgent(): Promise<string> {
  const [row] = await app.db
    .insert(siteAgents)
    .values({
      scope: "personal",
      ownerUserId: alice,
      slug: `p-${randomUUID().slice(0, 8)}`,
      frontmatter: { name: "P" },
    })
    .returning({ id: siteAgents.id });
  if (!row) throw new Error("no agent");
  await app.db
    .insert(siteAgentDraftBlobs)
    .values({ agentId: row.id, sha256: sha("v1"), textContent: "v1", size: 2 });
  return row.id;
}

const revision = (agentId: string, rev: number, extra: Record<string, unknown> = {}) => ({
  teamId: teamA,
  agentId,
  rev,
  authorKind: "member" as const,
  authorUserId: alice,
  summary: "Changed Starters",
  fields: ["starters"],
  frontmatter: { name: "A" },
  promptSha256: sha("v1"),
  ...extra,
});

const insertRevision = (values: ReturnType<typeof revision>) =>
  inTeam((tx) => tx.insert(teamAgentDraftRevisions).values(values));

describe("team_agent_draft_revisions", () => {
  it("names its author: a member without a run, an agent with one", async () => {
    const id = await teamAgent();
    expect(await sqlState(insertRevision(revision(id, 1)))).toBeUndefined();
    expect(
      await sqlState(insertRevision(revision(id, 2, { authorKind: "agent", runId: randomUUID() }))),
    ).toBeUndefined();
    expect(await sqlState(insertRevision(revision(id, 3, { authorKind: "agent" })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 4, { runId: randomUUID() })))).toBe("23514");
  });

  it("bounds the summary, fields, memory and prompt reference", async () => {
    const id = await teamAgent();
    expect(await sqlState(insertRevision(revision(id, 1, { summary: "" })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 2, { summary: "x".repeat(201) })))).toBe(
      "23514",
    );
    expect(await sqlState(insertRevision(revision(id, 3, { fields: ["secret"] })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 4, { memory: "lots" })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 5, { promptSha256: sha("v2") })))).toBe(
      "23503",
    );
    expect(await sqlState(insertRevision(revision(id, 6, { restoredFrom: 6 })))).toBe("23514");
    expect(
      await sqlState(insertRevision(revision(id, 7, { memory: "off", restoredFrom: 1 }))),
    ).toBeUndefined();
  });

  it("never changes, except a squash's growing count and its summary", async () => {
    const id = await teamAgent();
    await insertRevision(revision(id, 1));
    const update = (set: string) =>
      sqlState(
        inTeam((tx) =>
          tx.execute(
            sql.raw(
              `UPDATE team_agent_draft_revisions SET ${set} WHERE team_id = '${teamA}' AND agent_id = '${id}' AND rev = 1`,
            ),
          ),
        ),
      );
    expect(await update(`squashed = 3, summary = 'Earlier changes'`)).toBeUndefined();
    expect(await update(`squashed = 2`)).toBe("55000");
    expect(await update(`frontmatter = '{}'::jsonb`)).toBe("55000");
    expect(await update(`fields = '{}'::text[]`)).toBe("55000");
    expect(await update(`rev = 9`)).toBe("55000");
  });

  it("goes with its agent, prompt texts and held changes too", async () => {
    const id = await teamAgent();
    await insertRevision(revision(id, 1));
    await inTeam((tx) =>
      tx.insert(teamAgentDraftHeldChanges).values({
        teamId: teamA,
        agentId: id,
        field: "prompt",
        kind: "queued",
        valueSha256: sha("v1"),
        authorUserId: alice,
      }),
    );
    await inTeam((tx) => tx.delete(teamAgents).where(eq(teamAgents.id, id)));
    const left = await admin.query(
      `SELECT (SELECT count(*) FROM team_agent_draft_revisions WHERE agent_id = $1)
            + (SELECT count(*) FROM team_agent_draft_blobs WHERE agent_id = $1)
            + (SELECT count(*) FROM team_agent_draft_held_changes WHERE agent_id = $1) AS n`,
      [id],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });
});

describe("agent draft blobs", () => {
  it("are written once and never rewritten", async () => {
    const id = await teamAgent();
    const state = await sqlState(
      inTeam((tx) =>
        tx.execute(
          sql`UPDATE team_agent_draft_blobs SET text_content = 'v2', size = 2 WHERE team_id = ${teamA} AND agent_id = ${id}`,
        ),
      ),
    );
    expect(state).toBe("55000");
    expect(
      await sqlState(
        inTeam((tx) =>
          tx
            .insert(teamAgentDraftBlobs)
            .values({ teamId: teamA, agentId: id, sha256: sha("x"), textContent: "x", size: 9 }),
        ),
      ),
    ).toBe("23514");
  });
});

describe("agent draft held changes", () => {
  const held = (agentId: string, extra: Record<string, unknown>) => ({
    teamId: teamA,
    agentId,
    authorUserId: alice,
    ...extra,
  });
  const insertHeld = (values: ReturnType<typeof held>) =>
    sqlState(
      inTeam((tx) =>
        tx
          .insert(teamAgentDraftHeldChanges)
          .values(values as typeof teamAgentDraftHeldChanges.$inferInsert),
      ),
    );

  it("holds a widening only of the five settings, from a run, with its classification", async () => {
    const id = await teamAgent();
    const widening = { kind: "widening", runId: randomUUID(), classification: { added: ["x"] } };
    expect(
      await insertHeld(held(id, { field: "connectors", value: ["jira"], ...widening })),
    ).toBeUndefined();
    expect(await insertHeld(held(id, { field: "starters", value: ["Hi"], ...widening }))).toBe(
      "23514",
    );
    expect(
      await insertHeld(
        held(id, { field: "memory", value: "all", kind: "widening", runId: randomUUID() }),
      ),
    ).toBe("23514");
    expect(
      await insertHeld(
        held(id, { field: "starters", value: ["Hi"], kind: "queued", runId: randomUUID() }),
      ),
    ).toBe("23514");
  });

  it("keeps one change per field and kind; prompt by hash only", async () => {
    const id = await teamAgent();
    expect(
      await insertHeld(held(id, { field: "name", value: "B", kind: "queued" })),
    ).toBeUndefined();
    expect(await insertHeld(held(id, { field: "name", value: "C", kind: "queued" }))).toBe("23505");
    expect(await insertHeld(held(id, { field: "prompt", value: "x", kind: "queued" }))).toBe(
      "23514",
    );
    expect(
      await insertHeld(held(id, { field: "prompt", valueSha256: sha("v1"), kind: "queued" })),
    ).toBeUndefined();
    expect(await insertHeld(held(id, { field: "nope", value: 1, kind: "queued" }))).toBe("23514");
  });
});

describe("site-wide twins", () => {
  it("hold personal drafts' revisions and held changes and go with the agent", async () => {
    const id = await personalAgent();
    await app.db.insert(siteAgentDraftRevisions).values({
      agentId: id,
      rev: 1,
      authorKind: "member",
      authorUserId: alice,
      summary: "Created",
      fields: [],
      frontmatter: { name: "P" },
      promptSha256: sha("v1"),
    });
    await app.db.insert(siteAgentDraftHeldChanges).values({
      agentId: id,
      field: "tools.allow",
      kind: "widening",
      value: ["*"],
      authorUserId: alice,
      runId: randomUUID(),
      classification: { added: ["*"] },
    });
    expect(
      await sqlState(
        app.db.execute(
          sql`UPDATE site_agent_draft_revisions SET summary = 'x', memory = 'off' WHERE agent_id = ${id}`,
        ),
      ),
    ).toBe("55000");
    await app.db.delete(siteAgents).where(eq(siteAgents.id, id));
    const left = await admin.query(
      `SELECT (SELECT count(*) FROM site_agent_draft_revisions WHERE agent_id = $1)
            + (SELECT count(*) FROM site_agent_draft_blobs WHERE agent_id = $1)
            + (SELECT count(*) FROM site_agent_draft_held_changes WHERE agent_id = $1) AS n`,
      [id],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });

  it("keep the builder turn's run and team together, and the draft memory valid", async () => {
    const id = await personalAgent();
    const set = (values: Partial<typeof siteAgents.$inferInsert>) =>
      sqlState(app.db.update(siteAgents).set(values).where(eq(siteAgents.id, id)));
    expect(await set({ builderRunId: randomUUID() })).toBe("23514");
    expect(await set({ builderRunId: randomUUID(), builderTeamId: teamA })).toBeUndefined();
    expect(await set({ draftMemory: "lots" as "all" })).toBe("23514");
    expect(await set({ draftMemory: "notes_only" })).toBeUndefined();
  });
});
