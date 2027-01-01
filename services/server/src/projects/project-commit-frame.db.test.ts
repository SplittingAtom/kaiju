import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { FRAME_HEADERS } from "../artifacts/serve.js";
import { WORKSPACE_FRAME_PREFIX } from "../artifacts/frame-document.js";
import { WORKSPACE_FRAME_MAX_BYTES } from "../routes/workspace-frame.js";
import { EventStreamFixture, PUBLIC_URL, type Person } from "../testing/event-stream-fixture.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { TestBrowser } from "../testing/browser.js";
import { projectBlobKey } from "./tree.js";

/**
 * KOBE-878 (html-iteration HI9): an HTML file of a project as it was at a commit, as the document
 * of the commit Compare's iframe, with exactly the workspace frame's headers, checks, 1 MB cap and
 * audit, for anyone who may view the project, in their active team.
 */
const fx = new EventStreamFixture();
const PREFIX = "kaiju/";
const objects = new MemoryObjects();
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  await fx.setup([{}], () => ({ blobs: { objects, prefix: PREFIX } }));
  app = createApp(fx.replica(0).deps);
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
  const carol = await fx.person("carol");
  const team = await fx.team(`pc-${randomBytes(3).toString("hex")}`, alice, [bob]);
  const a = browserFor(alice);
  a.team = team;
  const made = await a.post("/v1/projects", { name: `P ${randomBytes(2).toString("hex")}` });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const project = made.json as { id: string; slug: string };
  return { team, alice, bob, carol, project, a, b: browserFor(bob), c: browserFor(carol) };
}

type World = Awaited<ReturnType<typeof world>>;

/** Commit `seq` of the project holding `files` (path -> content), stored under its own keys. */
async function commit(w: World, seq: number, files: Record<string, string | Buffer>) {
  const { rows } = await fx.admin.query<{ id: string }>(
    `INSERT INTO project_commits (team_id, project_id, seq, author_user_id, author_kind, message,
                                  file_count, bytes)
     VALUES ($1, $2, $3, $4, 'user', 'c', $5, 0) RETURNING id`,
    [w.team, w.project.id, seq, w.alice.id, Object.keys(files).length],
  );
  const id = rows[0]?.id ?? "";
  await fx.admin.query(
    `UPDATE project_tree_entries SET until_seq = $3
      WHERE team_id = $1 AND project_id = $2 AND until_seq IS NULL`,
    [w.team, w.project.id, seq],
  );
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const key = projectBlobKey(PREFIX, w.team, w.project.id, sha(data));
    objects.objects.set(key, data);
    await fx.admin.query(
      `INSERT INTO project_tree_entries (team_id, project_id, from_seq, path, sha256, blob_ref,
                                         size_bytes, mime_type, executable)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'text/html', false)`,
      [w.team, w.project.id, seq, path, sha(data), key, data.length],
    );
  }
  await fx.admin.query(`UPDATE projects SET head_commit_id = $3 WHERE team_id = $1 AND id = $2`, [
    w.team,
    w.project.id,
    id,
  ]);
}

const frame = (w: World, seq: number | string, path: string, team: string | null = w.team) =>
  `/v1/projects/${w.project.id}/commits/${seq}/frame?${new URLSearchParams({
    path,
    ...(team === null ? {} : { team }),
  }).toString()}`;

async function downloads(team: string) {
  const { rows } = await fx.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'workspace.file_downloaded'`,
    [team],
  );
  return rows.map((r) => r.target);
}

describe("GET /v1/projects/{id}/commits/{seq}/frame", () => {
  it("serves the file as it was at the commit with exactly the frame headers, guard first, audited", async () => {
    const w = await world();
    await commit(w, 1, { "site/index.html": "<h1>one</h1>" });
    await commit(w, 2, { "site/index.html": "<h1>two</h1><script>1</script>" });
    const res = await w.a.get(frame(w, 1, "site/index.html"), {
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "iframe",
    });
    expect(res.status, res.text).toBe(200);
    expect(res.text).toBe(`${WORKSPACE_FRAME_PREFIX}<h1>one</h1>`);
    for (const [name, value] of Object.entries(FRAME_HEADERS)) {
      expect(res.headers.get(name), name).toBe(value);
    }
    expect(res.headers.get("content-security-policy")).toMatch(
      /^sandbox allow-scripts allow-forms;.*connect-src 'none'/,
    );
    expect(res.headers.get("set-cookie")).toBeNull();
    // A reader of the project (every workspace member) sees it too.
    const two = await w.b.get(frame(w, 2, "site/index.html"));
    expect(two.status).toBe(200);
    expect(two.text).toBe(`${WORKSPACE_FRAME_PREFIX}<h1>two</h1><script>1</script>`);
    expect(await downloads(w.team)).toEqual([
      { userId: w.alice.id, bytes: 12 },
      { userId: w.bob.id, bytes: 30 },
    ]);
  });

  it("refuses cross-site and top-level loads, another team, and non-members", async () => {
    const w = await world();
    await commit(w, 1, { "a.html": "<p>secret</p>" });
    for (const site of ["cross-site", "same-site"]) {
      const res = await w.a.get(frame(w, 1, "a.html"), { "sec-fetch-site": site });
      expect(res.status, site).toBe(403);
    }
    const top = await w.a.get(frame(w, 1, "a.html"), {
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "document",
    });
    expect(top.status).toBe(403);
    expect((await w.a.get(frame(w, 1, "a.html", null))).status).toBe(400);
    const stale = await w.a.get(frame(w, 1, "a.html", w.carol.id));
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "team_mismatch" });
    // Carol, in a team of her own, never reaches the project.
    const hers = await fx.team(`pd-${randomBytes(3).toString("hex")}`, w.carol);
    const other = await w.c.get(frame(w, 1, "a.html", hers));
    expect(other.status).toBe(404);
    expect(other.text).not.toContain("secret");
    expect(await downloads(w.team)).toEqual([]);
  });

  it("refuses files that are not HTML, unknown files and commits, bad parameters, and over the cap", async () => {
    const w = await world();
    const big = Buffer.alloc(WORKSPACE_FRAME_MAX_BYTES + 1, 0x61);
    await commit(w, 1, { "notes.md": "<script>1</script>", "a.html": "<p>x</p>", "big.html": big });
    const md = await w.a.get(frame(w, 1, "notes.md"));
    expect(md.status).toBe(400);
    expect(md.json).toMatchObject({ code: "not_frameable" });
    expect(md.headers.get("x-frame-options")).toBe("DENY");
    expect((await w.a.get(frame(w, 1, "missing.html"))).status).toBe(404);
    // An internal path is never served, even if a tree held one.
    expect((await w.a.get(frame(w, 1, ".kaiju/a.html"))).status).toBe(404);
    expect((await w.a.get(frame(w, 9, "a.html"))).status).toBe(404);
    expect((await w.a.get(frame(w, "x", "a.html"))).status).toBe(400);
    expect((await w.a.get(frame(w, 1, "../a.html"))).status).toBe(400);
    expect((await w.a.get(`${frame(w, 1, "a.html")}&version=base`)).status).toBe(400);
    expect((await w.a.get(frame(w, 1, "big.html"))).status).toBe(413);
    expect(await downloads(w.team)).toEqual([]);
  });

  it("answers 503 when the stored bytes are not the commit's", async () => {
    const w = await world();
    await commit(w, 1, { "a.html": "<p>x</p>" });
    objects.objects.set(
      projectBlobKey(PREFIX, w.team, w.project.id, sha("<p>x</p>")),
      Buffer.from("<p>y</p>"),
    );
    expect((await w.a.get(frame(w, 1, "a.html"))).status).toBe(503);
  });
});
