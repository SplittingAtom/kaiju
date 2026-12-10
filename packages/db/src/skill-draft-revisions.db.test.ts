import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import {
  skillDraftBlobs,
  skillDraftQueuedEdits,
  skillDraftRevisions,
  skillDrafts,
} from "./schema/index.js";
import { withTeam } from "./with-team.js";
import { pgCodeOf } from "./pg-errors.js";

/**
 * Draft revisions, their content and queued builder edits (KOBE-961, SB-8..SB-10, SB-D4): the
 * checks on author, summary and file set; a revision that never changes but for a squash; content
 * written once, by hash; queued edits that keep their content; all gone with the draft.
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
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'Revisions')`, [
    teamA,
    `rv-${teamA.slice(0, 8)}`,
  ]);
  alice = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Alice', $2)`, [
    alice,
    `${alice}@rv.test`,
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

async function newDraft(): Promise<string> {
  return inTeam(async (tx) => {
    const [row] = await tx
      .insert(skillDrafts)
      .values({ teamId: teamA, ownerUserId: alice, updatedBy: alice, name: "demo" })
      .returning({ id: skillDrafts.id });
    if (!row) throw new Error("no draft");
    return row.id;
  });
}

async function blob(draftId: string, text: string) {
  await inTeam((tx) =>
    tx.insert(skillDraftBlobs).values({
      teamId: teamA,
      draftId,
      sha256: sha(text),
      textContent: text,
      size: Buffer.byteLength(text),
    }),
  );
}

const revision = (draftId: string, rev: number, extra: Record<string, unknown> = {}) => ({
  teamId: teamA,
  draftId,
  rev,
  authorKind: "member" as const,
  authorUserId: alice,
  summary: "Edited SKILL.md",
  files: [{ path: "SKILL.md", sha256: sha("v1") }],
  ...extra,
});

const insertRevision = (values: ReturnType<typeof revision>) =>
  inTeam((tx) => tx.insert(skillDraftRevisions).values(values));

describe("skill_draft_revisions", () => {
  it("names its author: a member without a run, an agent with one", async () => {
    const id = await newDraft();
    expect(await sqlState(insertRevision(revision(id, 1)))).toBeUndefined();
    expect(
      await sqlState(insertRevision(revision(id, 2, { authorKind: "agent", runId: randomUUID() }))),
    ).toBeUndefined();
    expect(await sqlState(insertRevision(revision(id, 3, { authorKind: "agent" })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 4, { runId: randomUUID() })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 5, { authorKind: "robot" })))).toBe("23514");
  });

  it("bounds the summary and the file set", async () => {
    const id = await newDraft();
    expect(await sqlState(insertRevision(revision(id, 1, { summary: "" })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 2, { summary: "x".repeat(201) })))).toBe(
      "23514",
    );
    const many = Array.from({ length: 201 }, (_, i) => ({ path: `f${i}`, sha256: sha("x") }));
    expect(await sqlState(insertRevision(revision(id, 3, { files: many })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 4, { files: { a: 1 } })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 0)))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 5, { restoredFrom: 5 })))).toBe("23514");
    expect(await sqlState(insertRevision(revision(id, 6, { restoredFrom: 2 })))).toBeUndefined();
  });

  it("never changes, except a squash's growing count and its summary", async () => {
    const id = await newDraft();
    await insertRevision(revision(id, 1));
    const update = (set: string) =>
      sqlState(
        inTeam((tx) =>
          tx.execute(
            sql.raw(`UPDATE skill_draft_revisions SET ${set} WHERE draft_id = '${id}' AND rev = 1`),
          ),
        ),
      );
    expect(await update(`squashed = 3, summary = 'Earlier changes'`)).toBeUndefined();
    expect(await update(`squashed = 2`)).toBe("55000");
    expect(await update(`files = '[]'::jsonb`)).toBe("55000");
    expect(await update(`summary = 'x', restored_from = NULL`)).toBeUndefined();
    expect(await update(`author_user_id = author_user_id, rev = 9`)).toBe("55000");
  });
});

describe("skill_draft_blobs and queued edits", () => {
  it("keeps content by hash, written once", async () => {
    const id = await newDraft();
    await blob(id, "v1");
    expect(
      await sqlState(
        inTeam((tx) =>
          tx.insert(skillDraftBlobs).values({
            teamId: teamA,
            draftId: id,
            sha256: "not-a-hash",
            textContent: "v1",
            size: 2,
          }),
        ),
      ),
    ).toBe("23514");
    expect(
      await sqlState(
        inTeam((tx) =>
          tx
            .update(skillDraftBlobs)
            .set({ textContent: "v2" })
            .where(eq(skillDraftBlobs.draftId, id)),
        ),
      ),
    ).toBe("55000");
  });

  it("holds a queued edit's content while it waits", async () => {
    const id = await newDraft();
    await blob(id, "mine");
    const queue = (sha256: string | null, path = "SKILL.md") =>
      inTeam((tx) =>
        tx
          .insert(skillDraftQueuedEdits)
          .values({ teamId: teamA, draftId: id, path, sha256, authorUserId: alice }),
      );
    expect(await sqlState(queue(sha("mine")))).toBeUndefined();
    expect(await sqlState(queue(null, "references/a.md"))).toBeUndefined();
    expect(await sqlState(queue(sha("unknown"), "b.md"))).toBe("23503");
    const dropBlob = inTeam((tx) =>
      tx
        .delete(skillDraftBlobs)
        .where(and(eq(skillDraftBlobs.draftId, id), eq(skillDraftBlobs.sha256, sha("mine")))),
    );
    expect(await sqlState(dropBlob)).toBe("23503");
  });

  it("go with their draft", async () => {
    const id = await newDraft();
    await blob(id, "v1");
    await insertRevision(revision(id, 1));
    await inTeam((tx) =>
      tx.insert(skillDraftQueuedEdits).values({
        teamId: teamA,
        draftId: id,
        path: "SKILL.md",
        sha256: sha("v1"),
        authorUserId: alice,
      }),
    );
    await inTeam((tx) => tx.delete(skillDrafts).where(eq(skillDrafts.id, id)));
    const left = await admin.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM skill_draft_revisions WHERE draft_id = $1)
            + (SELECT count(*) FROM skill_draft_blobs WHERE draft_id = $1)
            + (SELECT count(*) FROM skill_draft_queued_edits WHERE draft_id = $1) AS n`,
      [id],
    );
    expect(Number(left.rows[0]?.n)).toBe(0);
  });
});
