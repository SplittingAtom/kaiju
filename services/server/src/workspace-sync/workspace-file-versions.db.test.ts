import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileVersionsResponseSchema, workspaceFileEntrySchema } from "@kaiju/protocol";
import { runEvents, withTeam } from "@kaiju/db";
import { createApp } from "../app.js";
import { FRAME_HEADERS } from "../artifacts/serve.js";
import { WORKSPACE_FRAME_PREFIX } from "../artifacts/frame-document.js";
import { EventStreamFixture, PUBLIC_URL, type Person } from "../testing/event-stream-fixture.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { RawBody, TestBrowser } from "../testing/browser.js";
import { recordFileVersions } from "../workspace-files/versions.js";
import { currentEntry, lockWorkspace } from "./store.js";
import { createWorkspaceSync, workspaceBlobKey, type WorkspaceSync } from "./index.js";

/**
 * Versions of workspace files (KOBE-877, html-iteration HI4/HI6) against a real Postgres: saves,
 * committed proposals and restores record versions (and `before_review` once per review start),
 * History lists them, a version's content and frame are the caller's own only, and Restore writes
 * a new version without touching the others.
 */
const fx = new EventStreamFixture();
const objects = new MemoryObjects();
const silent = { error: () => {}, warn: () => {}, info: () => {} };
const LIMITS = { maxFileBytes: 4 * 1024 * 1024, maxWorkspaceBytes: 32 * 1024 * 1024, maxFiles: 50 };
let sync: WorkspaceSync;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  await fx.setup([{}]);
  sync = createWorkspaceSync({ db: fx.db, objects, prefix: "", limits: LIMITS, log: silent });
  app = createApp(fx.replica(0).deps, {
    workspaceFiles: { sync, waker: { wake: () => Promise.resolve() } },
  });
});

afterAll(() => fx.teardown());

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function browserFor(p: Person, team: string): TestBrowser {
  const b = new TestBrowser(app, PUBLIC_URL);
  for (const [k, v] of p.browser.cookies) b.cookies.set(k, v);
  b.team = team;
  return b;
}

async function world() {
  const alice = await fx.person("alice");
  const bob = await fx.person("bob");
  const team = await fx.team(`fv-${randomBytes(3).toString("hex")}`, alice, [bob]);
  const runId = await fx.run(team, alice);
  return { team, alice, bob, runId, a: browserFor(alice, team), b: browserFor(bob, team) };
}
type World = Awaited<ReturnType<typeof world>>;

/** The agent's direct write (a server write here; a sandbox push behaves the same). */
async function agentWrite(w: World, who: Person, path: string, content: string | Buffer) {
  const data = Buffer.from(content);
  const owner = { teamId: w.team, userId: who.id };
  const key = workspaceBlobKey("", owner, sha(data));
  objects.objects.set(key, data);
  await fx.admin.query(
    `INSERT INTO workspace_blobs (team_id, user_id, sha256, size) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [w.team, who.id, sha(data), data.length],
  );
  await withTeam(fx.db, w.team, (tx) =>
    sync.putServerFile(
      tx,
      owner,
      { path, sha256: sha(data), size: data.length, blobKey: key },
      "user",
    ),
  );
  return sha(data);
}

const save = (b: TestBrowser, path: string, base: string, content: string | Buffer, extra = {}) =>
  b.put(
    `/v1/workspace/file?${new URLSearchParams({ path, base_sha256: base, ...extra }).toString()}`,
    new RawBody(content, "text/plain; charset=utf-8"),
  );

async function history(b: TestBrowser, path: string) {
  const res = await b.get(
    `/v1/workspace/file-versions?${new URLSearchParams({ path }).toString()}`,
  );
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return fileVersionsResponseSchema.parse(res.json).versions;
}

async function propose(w: World, path: string, content: string, base: string, runId = w.runId) {
  const proposalId = randomUUID();
  const toolCallId = `call-${randomBytes(3).toString("hex")}`;
  await withTeam(fx.db, w.team, (tx) =>
    tx.insert(runEvents).values({
      teamId: w.team,
      runId,
      type: "file.edit_proposed",
      payload: {
        tool_call_id: toolCallId,
        proposal_id: proposalId,
        path,
        base_sha256: base,
        content,
        summary: "Fix the opening hours",
      },
    }),
  );
  const { rows } = await fx.admin.query<{ thread_id: string }>(
    `SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2`,
    [w.team, runId],
  );
  return { proposal: proposalId, thread: rows[0]?.thread_id ?? "", toolCallId };
}

const FRAME = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "iframe" };

describe("recording versions (ac-1)", () => {
  it("records before_review once per review start, then each save", async () => {
    const w = await world();
    const v1 = await agentWrite(w, w.alice, "plan.md", "draft\n");
    expect(await history(w.a, "plan.md")).toEqual([]);
    expect((await save(w.a, "plan.md", v1, "mine\n")).status).toBe(200);
    expect((await save(w.a, "plan.md", sha("mine\n"), "mine again\n")).status).toBe(200);
    // The agent writes directly (not versioned); the next save keeps that write first.
    const agent = await agentWrite(w, w.alice, "plan.md", "agent rewrite\n");
    expect((await save(w.a, "plan.md", agent, "final\n")).status).toBe(200);
    const versions = await history(w.a, "plan.md");
    expect(versions.map((v) => [v.version, v.origin, v.sha256])).toEqual([
      [5, "member_save", sha("final\n")],
      [4, "before_review", agent],
      [3, "member_save", sha("mine again\n")],
      [2, "member_save", sha("mine\n")],
      [1, "before_review", v1],
    ]);
    expect(versions.map((v) => v.size_change)).toEqual([-8, 3, 6, -1, null]);
  });

  it("records a committed proposal with its run, tool call and summary", async () => {
    const w = await world();
    const base = await agentWrite(w, w.alice, "page.html", "<p>old</p>");
    const p = await propose(w, "page.html", "<p>new</p>", base);
    const res = await save(w.a, "page.html", base, "<p>new</p>", {
      proposal: p.proposal,
      thread: p.thread,
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const [commit, before] = await history(w.a, "page.html");
    expect(before?.origin).toBe("before_review");
    expect(commit).toMatchObject({
      origin: "proposal_commit",
      summary: "Fix the opening hours",
      thread_id: p.thread,
      run_id: w.runId,
    });
    const { rows } = await fx.admin.query<{ tool_call_id: string }>(
      `SELECT tool_call_id FROM workspace_file_versions WHERE team_id = $1 AND origin = 'proposal_commit'`,
      [w.team],
    );
    expect(rows).toEqual([{ tool_call_id: p.toolCallId }]);
  });

  it("saves an unverifiable proposal as a plain member save, never naming it", async () => {
    const w = await world();
    const base = await agentWrite(w, w.alice, "a.md", "a\n");
    // Another file's proposal, and another member's.
    const other = await propose(w, "b.md", "b\n", base);
    const wrongFile = await save(w.a, "a.md", base, "x\n", {
      proposal: other.proposal,
      thread: other.thread,
    });
    expect(wrongFile.status).toBe(200);
    const bobBase = await agentWrite(w, w.bob, "a.md", "a\n");
    const alices = await propose(w, "a.md", "x\n", base);
    const asBob = await save(w.b, "a.md", bobBase, "y\n", {
      proposal: alices.proposal,
      thread: alices.thread,
    });
    expect(asBob.status).toBe(200);
    // Alice's own proposal whose run events were compacted (expired).
    const expired = await propose(w, "a.md", "z\n", sha("x\n"));
    await fx.admin.query(
      `DELETE FROM run_events WHERE team_id = $1 AND payload->>'proposal_id' = $2`,
      [w.team, expired.proposal],
    );
    const late = await save(w.a, "a.md", sha("x\n"), "z\n", {
      proposal: expired.proposal,
      thread: expired.thread,
    });
    expect(late.status).toBe(200);
    const mine = await history(w.a, "a.md");
    expect(mine.map((v) => [v.origin, v.summary, v.run_id])).toEqual([
      ["member_save", null, null],
      ["member_save", null, null],
      ["before_review", null, null],
    ]);
    expect((await history(w.b, "a.md")).map((v) => [v.origin, v.run_id])).toEqual([
      ["member_save", null],
      ["before_review", null],
    ]);
  });

  it("refuses written content whose blob is gone, recording nothing", async () => {
    const w = await world();
    const owner = { teamId: w.team, userId: w.alice.id };
    const base = await agentWrite(w, w.alice, "g.md", "old\n");
    const data = Buffer.from("new\n");
    // As if a collection freed the content between the save's pre-check and its transaction.
    const outcome = await withTeam(fx.db, w.team, async (tx) => {
      await lockWorkspace(tx, owner);
      const before = await currentEntry(tx, owner, "g.md");
      return recordFileVersions(tx, owner, "g.md", {
        before,
        after: { sha256: sha(data), blobKey: workspaceBlobKey("", owner, sha(data)), size: 4 },
        bytes: data,
        intent: { origin: "member_save" },
      });
    });
    expect(outcome).toBe("deleting");
    expect(await history(w.a, "g.md")).toEqual([]);
    expect(base).toBe(sha("old\n"));
  });

  it("keeps no versions of binary files or files over 1 MB", async () => {
    const w = await world();
    const bin = await agentWrite(w, w.alice, "data.txt", Buffer.from([1, 0, 2]));
    expect((await save(w.a, "data.txt", bin, Buffer.from([3, 0, 4]))).status).toBe(200);
    expect(await history(w.a, "data.txt")).toEqual([]);
    const big = await agentWrite(w, w.alice, "big.md", "x".repeat(1024 * 1024 + 1));
    expect((await save(w.a, "big.md", big, "small\n")).status).toBe(200);
    // The replaced content is over the limit: only the save itself is kept.
    expect((await history(w.a, "big.md")).map((v) => v.origin)).toEqual(["member_save"]);
  });

  it("refuses to record content the collector is deleting (no version, no save)", async () => {
    const w = await world();
    const base = await agentWrite(w, w.alice, "c.md", "being collected\n");
    await fx.admin.query(
      `UPDATE workspace_blobs SET deleting = true WHERE team_id = $1 AND user_id = $2 AND sha256 = $3`,
      [w.team, w.alice.id, base],
    );
    const res = await save(w.a, "c.md", base, "new\n");
    expect(res.status).toBe(503);
    expect(await history(w.a, "c.md")).toEqual([]);
    const entry = await withTeam(fx.db, w.team, (tx) =>
      currentEntry(tx, { teamId: w.team, userId: w.alice.id }, "c.md"),
    );
    expect(entry?.sha256).toBe(base);
  });
});

describe("History, content and frame (ac-2, ac-3)", () => {
  it("shows a member only their own versions", async () => {
    const w = await world();
    const base = await agentWrite(w, w.alice, "s.html", "<p>secret</p>");
    expect((await save(w.a, "s.html", base, "<p>mine</p>")).status).toBe(200);
    const [latest] = await history(w.a, "s.html");
    expect(await history(w.b, "s.html")).toEqual([]);
    const id = latest?.id ?? "";
    expect((await w.b.get(`/v1/workspace/file-versions/${id}`)).status).toBe(404);
    expect(
      (await w.b.get(`/v1/workspace/version-frame?version=${id}&team=${w.team}`, FRAME)).status,
    ).toBe(404);
    expect((await w.b.post(`/v1/workspace/file-versions/${id}/restore`, {})).status).toBe(404);
    const own = await w.a.get(`/v1/workspace/file-versions/${id}`);
    expect(own.status).toBe(200);
    expect(own.text).toBe("<p>mine</p>");
    expect(own.headers.get("x-content-type-options")).toBe("nosniff");
    expect(own.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("frames an HTML version with exactly the frame headers, checks and audit", async () => {
    const w = await world();
    const base = await agentWrite(w, w.alice, "page.html", "<h1>first</h1>");
    expect((await save(w.a, "page.html", base, "<h1>second</h1>")).status).toBe(200);
    const first = (await history(w.a, "page.html")).find((v) => v.origin === "before_review");
    const url = `/v1/workspace/version-frame?version=${first?.id ?? ""}&team=${w.team}`;
    const res = await w.a.get(url, FRAME);
    expect(res.status).toBe(200);
    expect(res.text).toBe(`${WORKSPACE_FRAME_PREFIX}<h1>first</h1>`);
    for (const [name, value] of Object.entries(FRAME_HEADERS)) {
      expect(res.headers.get(name), name).toBe(value);
    }
    expect(res.headers.get("set-cookie")).toBeNull();
    const { rows } = await fx.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'workspace.file_downloaded'`,
      [w.team],
    );
    expect(rows.map((r) => r.target)).toEqual([{ userId: w.alice.id, bytes: 14 }]);
    // Cross-site and top-level loads, another active team, extra parameters.
    expect((await w.a.get(url, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await w.a.get(url, { ...FRAME, "sec-fetch-dest": "document" })).status).toBe(403);
    const stale = await w.a.get(
      `/v1/workspace/version-frame?version=${first?.id ?? ""}&team=${randomUUID()}`,
      FRAME,
    );
    expect(stale.status).toBe(409);
    expect((await w.a.get(`${url}&path=x`, FRAME)).status).toBe(400);
  });

  it("frames only HTML files, at most 1 MB", async () => {
    const w = await world();
    const base = await agentWrite(w, w.alice, "n.md", "# a\n");
    expect((await save(w.a, "n.md", base, "# b\n")).status).toBe(200);
    const [md] = await history(w.a, "n.md");
    const res = await w.a.get(
      `/v1/workspace/version-frame?version=${md?.id ?? ""}&team=${w.team}`,
      FRAME,
    );
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ code: "not_frameable" });
    const big = Buffer.from(`<p>${"x".repeat(1024 * 1024)}</p>`);
    const key = workspaceBlobKey("", { teamId: w.team, userId: w.alice.id }, sha(big));
    objects.objects.set(key, big);
    const { rows } = await fx.admin.query<{ id: string }>(
      `INSERT INTO workspace_file_versions (team_id, user_id, path, version, sha256, blob_key, size, origin)
       VALUES ($1, $2, 'big.html', 1, $3, $4, $5, 'member_save') RETURNING id`,
      [w.team, w.alice.id, sha(big), key, big.length],
    );
    const tooBig = await w.a.get(
      `/v1/workspace/version-frame?version=${rows[0]?.id ?? ""}&team=${w.team}`,
      FRAME,
    );
    expect(tooBig.status).toBe(413);
  });

  it("restores a version as a new version; history is never rewritten", async () => {
    const w = await world();
    const v1 = await agentWrite(w, w.alice, "r.md", "one\n");
    expect((await save(w.a, "r.md", v1, "two\n")).status).toBe(200);
    const before = await history(w.a, "r.md");
    const first = before.find((v) => v.version === 1);
    const stale = await w.a.post(`/v1/workspace/file-versions/${first?.id ?? ""}/restore`, {
      base_sha256: v1,
    });
    expect(stale.status).toBe(409);
    const res = await w.a.post(`/v1/workspace/file-versions/${first?.id ?? ""}/restore`, {
      base_sha256: sha("two\n"),
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(workspaceFileEntrySchema.parse(res.json).sha256).toBe(v1);
    const after = await history(w.a, "r.md");
    expect(after.map((v) => [v.version, v.origin])).toEqual([
      [3, "restore"],
      [2, "member_save"],
      [1, "before_review"],
    ]);
    expect(after.slice(1)).toEqual(before);
    const entry = await withTeam(fx.db, w.team, (tx) =>
      currentEntry(tx, { teamId: w.team, userId: w.alice.id }, "r.md"),
    );
    expect(entry?.sha256).toBe(v1);
  });

  it("hides versions of read-only paths and refuses bad requests", async () => {
    const w = await world();
    const res = await w.a.get(`/v1/workspace/file-versions?path=../x`);
    expect(res.status).toBe(400);
    expect((await w.a.get(`/v1/workspace/file-versions/not-a-uuid`)).status).toBe(400);
    expect((await w.a.get(`/v1/workspace/file-versions?path=.kaiju/x`)).status).toBe(404);
    expect((await w.a.get(`/v1/workspace/file-versions?path=projects/p/a.md`)).status).toBe(404);
    expect((await w.a.get(`/v1/workspace/file-versions/${randomUUID()}`)).status).toBe(404);
  });
});
