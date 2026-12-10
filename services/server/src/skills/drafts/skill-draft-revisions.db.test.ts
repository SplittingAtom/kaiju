import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { skillDraftChangeSchema, type SkillDraftChange } from "@kaiju/protocol";
import { EventStreamFixture, PUBLIC_URL, type Person } from "../../testing/event-stream-fixture.js";
import { RawBody, type TestBrowser } from "../../testing/browser.js";
import { SseReader } from "../../testing/sse.js";
import { releaseDraftsOfRun } from "./turn-end.js";

/**
 * KOBE-961 (skill builder SB-8..SB-10, SB-D4) against a real Postgres: every content change of a
 * draft is a revision with its author and a summary; Undo walks back and restore puts back any
 * kept revision; the last 100 are kept, older ones squashed; edits made while an agent turn holds
 * the draft are held and applied on top when it ends; open editors hear `skill_draft.changed`
 * through the real NOTIFY, and nobody who can't open the draft hears anything but `gone`.
 */
const fx = new EventStreamFixture();
const WAIT_MS = 5_000;

beforeAll(async () => {
  await fx.setup([{ timings: { keepaliveMs: 100, revalidateMs: 60_000 } }]);
});

afterAll(() => fx.teardown());

const text = (s: string) => new RawBody(s, "text/plain; charset=utf-8");
const ifMatch = (rev: number) => ({ "if-match": `"${rev}"` });
const rows = async <T>(sqlText: string, params: unknown[]) =>
  (await fx.admin.query(sqlText, params)).rows as T[];

interface World {
  readonly team: string;
  readonly owner: Person;
  readonly other: Person;
}

async function world(): Promise<World> {
  const owner = await fx.person(`o${randomBytes(2).toString("hex")}`);
  const other = await fx.person(`m${randomBytes(2).toString("hex")}`);
  const team = await fx.team(`rv-${randomBytes(3).toString("hex")}`, owner, [other]);
  return { team, owner, other };
}

async function create(b: TestBrowser, name: string): Promise<{ id: string; rev: number }> {
  const res = await b.post("/v1/skills/drafts", { name });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.draft as { id: string; rev: number };
}

const put = (b: TestBrowser, id: string, path: string, rev: number, body: string) =>
  b.request("PUT", `/v1/skills/drafts/${id}/files/${path}`, text(body), ifMatch(rev));
const del = (b: TestBrowser, id: string, path: string, rev: number) =>
  b.request("DELETE", `/v1/skills/drafts/${id}/files/${path}`, undefined, ifMatch(rev));

interface RevisionJson {
  rev: number;
  author: { kind: string; userId: string; name: string | null };
  runId: string | null;
  summary: string;
  restoredFrom: number | null;
  squashed: number;
  files: { path: string; sha256: string }[];
}

async function revisions(b: TestBrowser, id: string) {
  const res = await b.get(`/v1/skills/drafts/${id}/revisions`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as {
    draft: { rev: number };
    agentTurn: boolean;
    revisions: RevisionJson[];
    queued: { path: string; deleted: boolean }[];
  };
}

const fileText = async (b: TestBrowser, id: string, path: string) => {
  const res = await b.get(`/v1/skills/drafts/${id}/files/${path}`);
  return res.status === 200 ? res.text : null;
};

describe("revisions, Undo and restore (ac-1)", () => {
  it("records every change with its author and summary; Undo walks back; restore puts back", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-walk");
    expect((await put(b, d.id, "references/a.md", 1, "v1")).json.rev).toBe(2);
    expect((await put(b, d.id, "references/a.md", 2, "v2")).json.rev).toBe(3);
    expect((await del(b, d.id, "references/a.md", 3)).json.rev).toBe(4);
    const list = await revisions(b, d.id);
    expect(list.revisions.map((r) => [r.rev, r.author.kind, r.author.userId, r.summary])).toEqual([
      [4, "member", w.owner.id, "Deleted references/a.md"],
      [3, "member", w.owner.id, "Edited references/a.md"],
      [2, "member", w.owner.id, "Added references/a.md"],
      [1, "member", w.owner.id, "Created the draft"],
    ]);
    expect(list.revisions[0]?.author.name).toBe(
      (await rows<{ name: string }>(`SELECT name FROM users WHERE id = $1`, [w.owner.id]))[0]?.name,
    );
    const atThree = await b.get(`/v1/skills/drafts/${d.id}/revisions/3/files/references/a.md`);
    expect([atThree.status, atThree.text]).toEqual([200, "v2"]);

    const undo = await b.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined, ifMatch(4));
    expect(undo.status, JSON.stringify(undo.json)).toBe(200);
    expect(undo.json).toMatchObject({ rev: 5, restoredFrom: 3 });
    expect(await fileText(b, d.id, "references/a.md")).toBe("v2");
    // A second Undo goes further back, not forward again.
    const again = await b.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined, ifMatch(5));
    expect(again.json).toMatchObject({ rev: 6, restoredFrom: 2 });
    expect(await fileText(b, d.id, "references/a.md")).toBe("v1");
    const heads = (await revisions(b, d.id)).revisions.slice(0, 2).map((r) => r.summary);
    expect(heads).toEqual(["Undid: Edited references/a.md", "Undid: Deleted references/a.md"]);

    const stale = await b.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined, ifMatch(5));
    expect([stale.status, stale.json.code]).toEqual([409, "stale_revision"]);
    const back = await b.request(
      "POST",
      `/v1/skills/drafts/${d.id}/revisions/1/restore`,
      undefined,
      ifMatch(6),
    );
    expect(back.json).toMatchObject({ rev: 7, restoredFrom: 1 });
    expect(await fileText(b, d.id, "references/a.md")).toBeNull();
    const gone = await b.request(
      "POST",
      `/v1/skills/drafts/${d.id}/revisions/99/restore`,
      undefined,
      ifMatch(7),
    );
    expect([gone.status, gone.json.code]).toEqual([404, "no_such_revision"]);
    expect((await b.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined)).status).toBe(428);
    // Each put-back is audited (review L3).
    const audit = await rows<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'skill.draft.restored' ORDER BY seq`,
      [w.team],
    );
    expect(audit.map((a) => a.target)).toEqual([
      { draftId: d.id, draftRevision: 5, restoredFrom: 3, undo: true },
      { draftId: d.id, draftRevision: 6, restoredFrom: 2, undo: true },
      { draftId: d.id, draftRevision: 7, restoredFrom: 1, undo: false },
    ]);
  });

  it("answers nobody who may not edit the draft", async () => {
    const w = await world();
    const d = await create(w.owner.browser, "rev-private");
    const o = w.other.browser;
    expect((await o.get(`/v1/skills/drafts/${d.id}/revisions`)).status).toBe(404);
    expect((await o.get(`/v1/skills/drafts/${d.id}/revisions/1/files/SKILL.md`)).status).toBe(404);
    expect(
      (await o.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined, ifMatch(1))).status,
    ).toBe(404);
  });

  it("keeps the last 100 revisions and squashes older ones into the oldest kept", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-many");
    let rev = d.rev;
    for (let i = 0; i < 104; i += 1) {
      const res = await put(b, d.id, "references/n.md", rev, `n${i}`);
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      rev = res.json.rev as number;
    }
    const list = (await revisions(b, d.id)).revisions;
    expect(list).toHaveLength(100);
    expect(list[0]?.rev).toBe(105);
    expect(list.at(-1)).toMatchObject({ rev: 6, squashed: 5 });
    // Content nothing names any more is gone with the squashed revisions.
    const [blobs] = await rows<{ n: string }>(
      `SELECT count(*) AS n FROM skill_draft_blobs WHERE draft_id = $1`,
      [d.id],
    );
    expect(Number(blobs?.n)).toBe(101); // SKILL.md and the 100 kept versions of n.md
  });

  it("gives a draft from before revisions its files as a first revision, so Undo works", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-old");
    await fx.admin.query(`DELETE FROM skill_draft_revisions WHERE draft_id = $1`, [d.id]);
    const md = await fileText(b, d.id, "SKILL.md");
    expect((await put(b, d.id, "SKILL.md", 1, `${md ?? ""}\nMore.\n`)).json.rev).toBe(2);
    expect((await revisions(b, d.id)).revisions.map((r) => r.rev)).toEqual([2, 1]);
    await b.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined, ifMatch(2));
    expect(await fileText(b, d.id, "SKILL.md")).toBe(md);
  });
});

describe("edits during an agent turn (ac-3)", () => {
  it("holds a member's edits while the turn lasts and applies them on top after it", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-held");
    expect((await put(b, d.id, "references/keep.md", 1, "keep")).json.rev).toBe(2);
    const runId = await fx.run(w.team, w.owner);
    await fx.admin.query(`UPDATE skill_drafts SET agent_run_id = $2 WHERE id = $1`, [d.id, runId]);
    expect((await b.get(`/v1/skills/drafts/${d.id}`)).json.agentTurn).toBe(true);

    // Held: 202, no revision, the file unchanged; a stale If-Match does not matter.
    const first = await put(b, d.id, "references/mine.md", 1, "first");
    expect([first.status, first.json.replacedHeld]).toEqual([202, null]);
    // A later held edit of the same path replaces it and says whose it replaced (review L4).
    const held = await put(b, d.id, "references/mine.md", 1, "mine");
    expect([held.status, held.json.queued, held.json.rev]).toEqual([202, true, 2]);
    expect(held.json.replacedHeld).toMatchObject({ authorUserId: w.owner.id });
    expect((await del(b, d.id, "references/keep.md", 2)).status).toBe(202);
    expect((await del(b, d.id, "references/none.md", 2)).status).toBe(404);
    expect(await fileText(b, d.id, "references/mine.md")).toBeNull();
    const during = await revisions(b, d.id);
    expect(during.agentTurn).toBe(true);
    expect(during.queued.map((q) => [q.path, q.deleted])).toEqual([
      ["references/mine.md", false],
      ["references/keep.md", true],
    ]);
    const undo = await b.request("POST", `/v1/skills/drafts/${d.id}/undo`, undefined, ifMatch(2));
    expect([undo.status, undo.json.code]).toEqual([409, "agent_turn"]);

    await fx.complete(w.team, runId);
    await releaseDraftsOfRun(fx.db, w.team, runId);
    const after = await revisions(b, d.id);
    expect(after.agentTurn).toBe(false);
    expect(after.queued).toEqual([]);
    expect(after.revisions[0]).toMatchObject({
      rev: 3,
      author: { kind: "member", userId: w.owner.id },
      summary: "Applied 2 edits made during the agent's turn",
    });
    expect(await fileText(b, d.id, "references/mine.md")).toBe("mine");
    expect(await fileText(b, d.id, "references/keep.md")).toBeNull();
    const [draft] = await rows<{ agent_run_id: string | null }>(
      `SELECT agent_run_id FROM skill_drafts WHERE id = $1`,
      [d.id],
    );
    expect(draft?.agent_run_id).toBeNull();
  });

  it("applies held edits on the next read when the run's end was not heard", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-late");
    const runId = await fx.run(w.team, w.owner);
    await fx.admin.query(`UPDATE skill_drafts SET agent_run_id = $2 WHERE id = $1`, [d.id, runId]);
    expect((await put(b, d.id, "references/x.md", 1, "x")).status).toBe(202);
    await fx.complete(w.team, runId);
    const read = await b.get(`/v1/skills/drafts/${d.id}`);
    expect(read.json).toMatchObject({ agentTurn: false, draft: { rev: 2 } });
    expect(await fileText(b, d.id, "references/x.md")).toBe("x");
  });
});

class Changes {
  constructor(readonly reader: SseReader) {}
  async within(): Promise<{ event: string; change: SkillDraftChange } | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no change within the wait")), WAIT_MS);
    });
    const next = async () => {
      for (;;) {
        const frame = await this.reader.next();
        if (!frame) return undefined;
        if (frame.data !== undefined)
          return {
            event: frame.event ?? "",
            change: skillDraftChangeSchema.parse(JSON.parse(frame.data)),
          };
      }
    };
    try {
      return await Promise.race([next(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function request(p: Person, url: string) {
  return fx.replica(0).app.request(url, {
    headers: {
      cookie: [...p.browser.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      "x-forwarded-for": p.browser.ip,
      accept: "text/event-stream",
    },
  });
}

const changesUrl = (id: string, team: string) =>
  `${PUBLIC_URL}/v1/skills/drafts/${id}/changes?team=${team}`;

async function open(p: Person, id: string, team: string): Promise<Changes> {
  const res = await request(p, changesUrl(id, team));
  expect(res.status, res.status === 200 ? "" : await res.text()).toBe(200);
  return new Changes(new SseReader(res.body));
}

describe("GET /v1/skills/drafts/:id/changes (ac-2)", () => {
  it("catches up, then tells every open editor of each change, held edits included", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-live");
    const tab = await open(w.owner, d.id, w.team);
    expect(await tab.within()).toMatchObject({
      event: "skill_draft.state",
      change: { draft_id: d.id, rev: 1, agent_turn: false, queued_edits: 0, gone: false },
    });
    expect((await put(b, d.id, "references/a.md", 1, "a")).status).toBe(200);
    const changed = await tab.within();
    expect(changed?.event).toBe("skill_draft.changed");
    expect(changed?.change).toMatchObject({
      rev: 2,
      revision: {
        rev: 2,
        summary: "Added references/a.md",
        author: { kind: "member", user_id: w.owner.id, run_id: null },
      },
    });
    const runId = await fx.run(w.team, w.owner);
    await fx.admin.query(`UPDATE skill_drafts SET agent_run_id = $2 WHERE id = $1`, [d.id, runId]);
    expect((await put(b, d.id, "references/b.md", 2, "b")).status).toBe(202);
    expect((await tab.within())?.change).toMatchObject({
      rev: 2,
      agent_turn: true,
      queued_edits: 1,
    });
    await fx.complete(w.team, runId);
    await releaseDraftsOfRun(fx.db, w.team, runId);
    expect((await tab.within())?.change).toMatchObject({
      rev: 3,
      agent_turn: false,
      queued_edits: 0,
    });
    // Deleted: one last `gone`, then the stream ends.
    expect((await b.request("DELETE", `/v1/skills/drafts/${d.id}`)).status).toBe(204);
    expect((await tab.within())?.change).toMatchObject({ gone: true, rev: 0 });
    expect(await tab.within()).toBeUndefined();
  });

  it("never opens for someone who can't edit the draft, and ends when sharing stops", async () => {
    const w = await world();
    const b = w.owner.browser;
    const d = await create(b, "rev-shared");
    expect((await request(w.other, changesUrl(d.id, w.team))).status).toBe(404);
    expect((await request(w.owner, changesUrl(d.id, randomUUID()))).status).toBe(409);
    // A Contributor co-edits a shared draft and follows it until sharing stops.
    await fx.admin.query(
      `UPDATE team_members SET role = 'contributor' WHERE team_id = $1 AND user_id = $2`,
      [w.team, w.other.id],
    );
    expect(
      (await b.request("PATCH", `/v1/skills/drafts/${d.id}`, { shared: true }, ifMatch(1))).status,
    ).toBe(200);
    const theirs = await open(w.other, d.id, w.team);
    expect((await theirs.within())?.event).toBe("skill_draft.state");
    expect(
      (await b.request("PATCH", `/v1/skills/drafts/${d.id}`, { shared: false }, ifMatch(2))).status,
    ).toBe(200);
    expect((await theirs.within())?.change).toMatchObject({ gone: true });
    expect(await theirs.within()).toBeUndefined();
  });
});
