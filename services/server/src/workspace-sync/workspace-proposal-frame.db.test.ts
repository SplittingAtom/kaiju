import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runEvents, withTeam } from "@kaiju/db";
import { createApp } from "../app.js";
import { FRAME_HEADERS } from "../artifacts/serve.js";
import { WORKSPACE_FRAME_PREFIX } from "../artifacts/frame-document.js";
import { WORKSPACE_FRAME_MAX_BYTES } from "../routes/workspace-frame.js";
import { EventStreamFixture, PUBLIC_URL, type Person } from "../testing/event-stream-fixture.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { TestBrowser } from "../testing/browser.js";
import { projectBlobKey } from "../projects/tree.js";
import { createWorkspaceSync, workspaceBlobKey, type WorkspaceSync } from "./index.js";

/**
 * The proposal frame (KOBE-873, spec html-iteration HI8) against a real Postgres: a pending
 * `propose_file_edit` proposal's content (or the version it was based on) as an iframe document,
 * with exactly the workspace frame's headers, checks and audit, and only for the member who owns
 * the conversation the proposal was made in, in their active team.
 */
const fx = new EventStreamFixture();
const PREFIX = "kaiju/";
/** The conversation each recorded proposal was made in (the route names it in `thread`). */
const threadOf = new Map<string, string>();
const objects = new MemoryObjects();
const silent = { error: () => {}, warn: () => {}, info: () => {} };
const LIMITS = { maxFileBytes: 4 * 1024 * 1024, maxWorkspaceBytes: 16 * 1024 * 1024, maxFiles: 50 };
let sync: WorkspaceSync;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  await fx.setup([{}], () => ({ blobs: { objects, prefix: PREFIX } }));
  sync = createWorkspaceSync({ db: fx.db, objects, prefix: "", limits: LIMITS, log: silent });
  app = createApp(fx.replica(0).deps, {
    workspaceFiles: { sync, waker: { wake: () => Promise.resolve() } },
  });
});

afterAll(() => fx.teardown());

function browserFor(p: Person): TestBrowser {
  const b = new TestBrowser(app, PUBLIC_URL);
  for (const [k, v] of p.browser.cookies) b.cookies.set(k, v);
  return b;
}

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

async function world() {
  const alice = await fx.person("alice");
  const bob = await fx.person("bob");
  const team = await fx.team(`pf-${randomBytes(3).toString("hex")}`, alice, [bob]);
  const runId = await fx.run(team, alice);
  return { team, alice, bob, runId, a: browserFor(alice), b: browserFor(bob) };
}

type World = Awaited<ReturnType<typeof world>>;

async function seed(team: string, who: Person, path: string, content: string | Buffer) {
  const data = Buffer.from(content);
  const owner = { teamId: team, userId: who.id };
  const key = workspaceBlobKey("", owner, sha(data));
  objects.objects.set(key, data);
  await withTeam(fx.db, team, (tx) =>
    sync.putServerFile(
      tx,
      owner,
      { path, sha256: sha(data), size: data.length, blobKey: key },
      "user",
    ),
  );
  return key;
}

/** Records a `file.edit_proposed` event in `runId` (default: the world's run, Alice's thread). */
async function propose(
  w: World,
  path: string,
  content: string,
  extra: { base?: string; runId?: string; project?: { id: string; seq: number } } = {},
): Promise<string> {
  const proposalId = randomUUID();
  await withTeam(fx.db, w.team, (tx) =>
    tx.insert(runEvents).values({
      teamId: w.team,
      runId: extra.runId ?? w.runId,
      type: "file.edit_proposed",
      payload: {
        tool_call_id: `call-${randomBytes(3).toString("hex")}`,
        proposal_id: proposalId,
        path,
        ...(extra.base === undefined ? {} : { base_sha256: extra.base }),
        ...(extra.project === undefined
          ? {}
          : { project_id: extra.project.id, base_commit_seq: extra.project.seq }),
        content,
        summary: "Rewrites the page",
      },
    }),
  );
  const { rows } = await fx.admin.query<{ thread_id: string }>(
    `SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2`,
    [w.team, extra.runId ?? w.runId],
  );
  threadOf.set(proposalId, rows[0]?.thread_id ?? "");
  return proposalId;
}

const frame = (
  proposal: string,
  team: string | undefined,
  version?: string,
  thread = threadOf.get(proposal) ?? randomUUID(),
) =>
  `/v1/workspace/proposal-frame?proposal=${proposal}&thread=${thread}${
    team === undefined ? "" : `&team=${team}`
  }${version === undefined ? "" : `&version=${version}`}`;

/** A project of the world's team with one commit holding `content` at `rel`. */
async function projectWith(w: World, rel: string, content: string) {
  const b = browserFor(w.alice);
  b.team = w.team;
  const made = await b.post("/v1/projects", { name: `P ${randomBytes(2).toString("hex")}` });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const project = made.json as { id: string; slug: string };
  const data = Buffer.from(content);
  const key = projectBlobKey(PREFIX, w.team, project.id, sha(data));
  objects.objects.set(key, data);
  await fx.admin.query(
    `WITH c AS (
       INSERT INTO project_commits (team_id, project_id, seq, author_user_id, author_kind,
                                    message, file_count, bytes)
       VALUES ($1, $2, 1, $3, 'user', 'first', 1, $7) RETURNING id),
     e AS (
       INSERT INTO project_tree_entries (team_id, project_id, from_seq, path, sha256, blob_ref,
                                         size_bytes, mime_type, executable)
       VALUES ($1, $2, 1, $4, $5, $6, $7, 'text/html', false))
     UPDATE projects SET head_commit_id = (SELECT id FROM c) WHERE team_id = $1 AND id = $2`,
    [w.team, project.id, w.alice.id, rel, sha(data), key, data.length],
  );
  return project;
}

async function downloads(team: string) {
  const { rows } = await fx.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'workspace.file_downloaded'`,
    [team],
  );
  return rows.map((r) => r.target);
}

describe("GET /v1/workspace/proposal-frame", () => {
  it("serves the caller's proposed page with exactly the frame headers, guard first, audited", async () => {
    const w = await world();
    const base = "<h1>old</h1>";
    await seed(w.team, w.alice, "site/index.html", base);
    const id = await propose(w, "site/index.html", "<h1>new</h1><script>1</script>", {
      base: sha(base),
    });
    const res = await w.a.get(frame(id, w.team), {
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "iframe",
    });
    expect(res.status).toBe(200);
    expect(res.text).toBe(`${WORKSPACE_FRAME_PREFIX}<h1>new</h1><script>1</script>`);
    for (const [name, value] of Object.entries(FRAME_HEADERS)) {
      expect(res.headers.get(name), name).toBe(value);
    }
    expect(res.headers.get("content-security-policy")).toMatch(
      /^sandbox allow-scripts allow-forms;.*connect-src 'none'/,
    );
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await downloads(w.team)).toEqual([{ userId: w.alice.id, bytes: 30 }]);
  });

  it("serves the version the proposal was based on, also after the file moved on", async () => {
    const w = await world();
    const base = "<!doctype html><p>first</p>";
    await seed(w.team, w.alice, "page.htm", base);
    const id = await propose(w, "page.htm", "<p>second</p>", { base: sha(base) });
    const now = await w.a.get(frame(id, w.team, "base"));
    expect(now.status).toBe(200);
    expect(now.text).toBe(`<!doctype html>${WORKSPACE_FRAME_PREFIX}<p>first</p>`);
    for (const [name, value] of Object.entries(FRAME_HEADERS)) {
      expect(now.headers.get(name), name).toBe(value);
    }
    // The file changed since: the workspace still holds the base's content-addressed copy (as a
    // sandbox push records it), which is served.
    await fx.admin.query(
      `INSERT INTO workspace_blobs (team_id, user_id, sha256, size) VALUES ($1, $2, $3, $4)`,
      [w.team, w.alice.id, sha(base), Buffer.byteLength(base)],
    );
    await seed(w.team, w.alice, "page.htm", "<p>someone else</p>");
    const later = await w.a.get(frame(id, w.team, "base"));
    expect(later.status).toBe(200);
    expect(later.text).toBe(`<!doctype html>${WORKSPACE_FRAME_PREFIX}<p>first</p>`);
    expect(await downloads(w.team)).toHaveLength(2);
    // A proposed new file has no base.
    const created = await propose(w, "fresh.html", "<p>new</p>");
    const none = await w.a.get(frame(created, w.team, "base"));
    expect(none.status).toBe(404);
    expect(none.json).toMatchObject({ code: "not_found" });
  });

  it("refuses another member, even with the exact proposal id", async () => {
    const w = await world();
    const id = await propose(w, "a.html", "<p>alice only</p>");
    for (const version of [undefined, "base"]) {
      const res = await w.b.get(frame(id, w.team, version));
      expect(res.status).toBe(404);
      expect(res.text).not.toContain("alice only");
    }
    // A proposal in Bob's own conversation is not Alice's either.
    const bobRun = await fx.run(w.team, w.bob);
    const bobs = await propose(w, "b.html", "<p>bob only</p>", { runId: bobRun });
    expect((await w.a.get(frame(bobs, w.team))).status).toBe(404);
    expect((await w.b.get(frame(bobs, w.team))).status).toBe(200);
    expect(await downloads(w.team)).toEqual([{ userId: w.bob.id, bytes: 15 }]);
  });

  it("refuses a team that is not the active one, and another team's proposal", async () => {
    const w = await world();
    const id = await propose(w, "a.html", "<p>x</p>");
    expect((await w.a.get(frame(id, undefined))).status).toBe(400);
    const stale = await w.a.get(frame(id, randomUUID()));
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "team_mismatch", activeTeamId: w.team });
    // Alice in another team (now active) can't reach the first team's proposal under either id.
    const other = await fx.team(`pg-${randomBytes(3).toString("hex")}`, w.alice);
    expect((await w.a.get(frame(id, w.team))).status).toBe(409);
    expect((await w.a.get(frame(id, other))).status).toBe(404);
    expect(await downloads(w.team)).toEqual([]);
  });

  it("answers 404 once the proposal has expired (its run's events compacted)", async () => {
    const w = await world();
    const id = await propose(w, "a.html", "<p>x</p>");
    expect((await w.a.get(frame(id, w.team))).status).toBe(200);
    await fx.admin.query(
      `DELETE FROM run_events WHERE team_id = $1 AND type = 'file.edit_proposed' AND payload->>'proposal_id' = $2`,
      [w.team, id],
    );
    expect((await w.a.get(frame(id, w.team))).status).toBe(404);
    expect((await w.a.get(frame(randomUUID(), w.team))).status).toBe(404);
    // A deleted conversation takes its proposals with it.
    const kept = await propose(w, "b.html", "<p>y</p>");
    await fx.admin.query(
      `UPDATE threads SET deleted_at = now() WHERE team_id = $1 AND id = (SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2)`,
      [w.team, w.runId],
    );
    expect((await w.a.get(frame(kept, w.team))).status).toBe(404);
  });

  it("refuses cross-site and top-level loads before reading anything", async () => {
    const w = await world();
    const id = await propose(w, "a.html", "<p>x</p>");
    for (const site of ["cross-site", "same-site"]) {
      const res = await w.a.get(frame(id, w.team), { "sec-fetch-site": site });
      expect(res.status, site).toBe(403);
      expect(res.json).toMatchObject({ code: "forbidden_origin" });
    }
    expect((await w.a.get(frame(id, w.team), { origin: "https://evil.example" })).status).toBe(403);
    const top = await w.a.get(frame(id, w.team), {
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "document",
    });
    expect(top.status).toBe(403);
    expect(await downloads(w.team)).toEqual([]);
  });

  it("refuses proposals to files that are not HTML, and bad or extra parameters", async () => {
    const w = await world();
    for (const path of ["notes.md", "pic.svg", "page.html.txt"]) {
      const id = await propose(w, path, "<script>1</script>");
      const res = await w.a.get(frame(id, w.team));
      expect(res.status, path).toBe(400);
      expect(res.json, path).toMatchObject({ code: "not_frameable" });
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
    }
    const id = await propose(w, "a.html", "<p>x</p>");
    expect((await w.a.get(frame("not-a-uuid", w.team))).status).toBe(400);
    expect((await w.a.get(frame(id, w.team, "head"))).status).toBe(400);
    expect((await w.a.get(`${frame(id, w.team)}&path=a.html`)).status).toBe(400);
    expect(await downloads(w.team)).toEqual([]);
  });

  it("refuses a base over the frame cap, and answers 503 when its content is gone", async () => {
    const w = await world();
    const big = Buffer.alloc(WORKSPACE_FRAME_MAX_BYTES + 1, 0x61);
    await seed(w.team, w.alice, "big.html", big);
    const id = await propose(w, "big.html", "<p>small</p>", { base: sha(big) });
    const res = await w.a.get(frame(id, w.team, "base"));
    expect(res.status).toBe(413);
    expect(res.json).toMatchObject({ code: "file_too_large" });
    // The proposal itself is small and still served.
    expect((await w.a.get(frame(id, w.team))).status).toBe(200);

    const base = "<p>lost</p>";
    const key = await seed(w.team, w.alice, "lost.html", base);
    const lost = await propose(w, "lost.html", "<p>new</p>", { base: sha(base) });
    objects.lost.add(key);
    expect((await w.a.get(frame(lost, w.team, "base"))).status).toBe(503);
  });

  it("refuses a caller who is no longer a member, and needs a session", async () => {
    const w = await world();
    const bobRun = await fx.run(w.team, w.bob);
    const id = await propose(w, "b.html", "<p>bob</p>", { runId: bobRun });
    await fx.admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [
      w.team,
      w.bob.id,
    ]);
    const res = await w.b.get(frame(id, w.team));
    expect(res.status).toBe(403);
    expect(res.text).not.toContain("bob");
    const anon = new TestBrowser(app, PUBLIC_URL);
    expect((await anon.get(frame(id, w.team))).status).toBe(401);
  });

  it("looks a proposal up only in the conversation the request names", async () => {
    const w = await world();
    const id = await propose(w, "a.html", "<p>x</p>");
    const otherRun = await fx.run(w.team, w.alice);
    const { rows } = await fx.admin.query<{ thread_id: string }>(
      `SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2`,
      [w.team, otherRun],
    );
    const elsewhere = rows[0]?.thread_id ?? "";
    expect((await w.a.get(frame(id, w.team, undefined, elsewhere))).status).toBe(404);
    expect((await w.a.get(frame(id, w.team))).status).toBe(200);
    expect((await w.a.get(frame(id, w.team).replace(/&thread=[^&]+/, ""))).status).toBe(400);
  });

  it("a project file: base from the project's storage, and nothing once the project is not viewable", async () => {
    const w = await world();
    const base = "<!doctype html><p>head</p>";
    const project = await projectWith(w, "page.html", base);
    const path = `projects/${project.slug}/page.html`;
    const id = await propose(w, path, "<p>proposed</p>", {
      base: sha(base),
      project: { id: project.id, seq: 1 },
    });
    const old = await w.a.get(frame(id, w.team, "base"));
    expect(old.status).toBe(200);
    expect(old.text).toBe(`<!doctype html>${WORKSPACE_FRAME_PREFIX}<p>head</p>`);
    for (const [name, value] of Object.entries(FRAME_HEADERS)) {
      expect(old.headers.get(name), name).toBe(value);
    }
    expect((await w.a.get(frame(id, w.team))).status).toBe(200);
    // A project the caller can no longer view (here: one that is not there) serves neither.
    const gone = await propose(w, "projects/gone/page.html", "<p>secret</p>", {
      base: sha(base),
      project: { id: randomUUID(), seq: 1 },
    });
    for (const version of [undefined, "base"]) {
      const res = await w.a.get(frame(gone, w.team, version));
      expect(res.status, version).toBe(404);
      expect(res.text).not.toContain("secret");
    }
  });
});

/**
 * KOBE-878 (html-iteration HI10): the content a proposal was based on, for the review's
 * three-way merge ("Apply to the current file") once the file has moved on. Any text file, the
 * same owner and conversation rules as the proposal frame, a download (never a document).
 */
const baseUrl = (proposal: string, thread = threadOf.get(proposal) ?? randomUUID()) =>
  `/v1/workspace/proposal-base?proposal=${proposal}&thread=${thread}`;

describe("GET /v1/workspace/proposal-base", () => {
  it("answers the base as an attachment, also after the file moved on, audited", async () => {
    const w = await world();
    const base = "# Plan\n\nfirst\n";
    await seed(w.team, w.alice, "notes/plan.md", base);
    const id = await propose(w, "notes/plan.md", "# Plan\n\nsecond\n", { base: sha(base) });
    await fx.admin.query(
      `INSERT INTO workspace_blobs (team_id, user_id, sha256, size) VALUES ($1, $2, $3, $4)`,
      [w.team, w.alice.id, sha(base), Buffer.byteLength(base)],
    );
    await seed(w.team, w.alice, "notes/plan.md", "# Plan\n\nedited\n");
    const res = await w.a.get(baseUrl(id));
    expect(res.status, res.text).toBe(200);
    expect(res.text).toBe(base);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await downloads(w.team)).toEqual([{ userId: w.alice.id, bytes: base.length }]);
  });

  it("only for the conversation's owner, in the named conversation; a new file has no base", async () => {
    const w = await world();
    const base = "secret base\n";
    await seed(w.team, w.alice, "a.md", base);
    const id = await propose(w, "a.md", "b\n", { base: sha(base) });
    const other = await w.b.get(baseUrl(id));
    expect(other.status).toBe(404);
    expect(other.text).not.toContain("secret");
    expect((await w.a.get(baseUrl(id, randomUUID()))).status).toBe(404);
    expect((await w.a.get(`${baseUrl(id)}&team=${w.team}`)).status).toBe(400);
    expect((await w.a.get(baseUrl("nope"))).status).toBe(400);
    const created = await propose(w, "new.md", "n\n");
    expect((await w.a.get(baseUrl(created))).status).toBe(404);
    const internal = await propose(w, ".kaiju/state.md", "x", { base: sha(base) });
    expect((await w.a.get(baseUrl(internal))).status).toBe(404);
    expect(await downloads(w.team)).toEqual([]);
  });

  it("refuses a base over the cap, and answers 503 when its content is gone", async () => {
    const w = await world();
    const big = Buffer.alloc(WORKSPACE_FRAME_MAX_BYTES + 1, 0x61);
    await seed(w.team, w.alice, "big.txt", big);
    const id = await propose(w, "big.txt", "small", { base: sha(big) });
    expect((await w.a.get(baseUrl(id))).status).toBe(413);
    const base = "lost\n";
    const key = await seed(w.team, w.alice, "lost.txt", base);
    const lost = await propose(w, "lost.txt", "new\n", { base: sha(base) });
    objects.lost.add(key);
    expect((await w.a.get(baseUrl(lost))).status).toBe(503);
  });
});
