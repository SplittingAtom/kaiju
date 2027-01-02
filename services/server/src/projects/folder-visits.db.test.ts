import pg from "pg";
import { describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import { createApp } from "../app.js";
import { delegationEnv } from "../kaiju-mcp/delegation.js";
import type { TestBrowser } from "../testing/browser.js";
import {
  folderWorld,
  put,
  removeFile,
  saveAll,
  waitingFor,
  type FolderWorld,
} from "../testing/direct-save-fixture.js";
import { browserFor, fx, sha, workspaceUpload } from "../testing/project-commits-fixture.js";
import { FOLDER_VISIT_MINUTES, openFolder } from "./folder-visits.js";

/** KOBE-1207 (Shared Folders UI8): files marked New and Updated since the member last opened a folder. */

const ok = (res: { status: number; json: any }) => {
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  return res.json as Record<string, any>;
};
const byPath = (body: Record<string, any>) =>
  Object.fromEntries((body.files as { path: string; mark: string }[]).map((f) => [f.path, f.mark]));
const open = async (b: TestBrowser, id: string) =>
  byPath(ok(await b.post(`/v1/projects/${id}/opened`, {})));
const marks = async (b: TestBrowser, id: string) =>
  byPath(ok(await b.get(`/v1/projects/${id}/changes`)));
const listed = async (b: TestBrowser, id: string) =>
  (ok(await b.get("/v1/projects?kind=folder")).projects as Record<string, any>[]).find(
    (p) => p.id === id,
  );

const visit = async (userId: string, folderId: string) =>
  (
    await fx.admin.query<{ seen_seq: number; opened_seq: number; opened_at: Date }>(
      `SELECT seen_seq, opened_seq, opened_at FROM folder_visits WHERE user_id = $1 AND folder_id = $2`,
      [userId, folderId],
    )
  ).rows[0];

/** The member's visit ends: as if they had opened the folder that long ago. */
const visitEnds = (userId: string, folderId: string) =>
  fx.admin.query(
    `UPDATE folder_visits SET opened_at = opened_at - make_interval(mins => $3)
      WHERE user_id = $1 AND folder_id = $2`,
    [userId, folderId, FOLDER_VISIT_MINUTES],
  );

/** A folder with `a.md` and `b.md` by dave, which bob opened a while ago. */
async function seenByBob(): Promise<FolderWorld & { id: string; bobId: string }> {
  const w = await folderWorld();
  const { id } = w.folder;
  ok(await put(w.dave, id, "a.md", "A1"));
  ok(await put(w.dave, id, "b.md", "B1"));
  const bobId = w.people.bob.id;
  expect(await open(w.as.bob, id)).toEqual({});
  await visitEnds(bobId, id);
  return { ...w, id, bobId };
}

describe("what is marked (ac-1, ac-2)", () => {
  it("nothing in a folder the member never opened, then what came since", async () => {
    const w = await folderWorld();
    const { id } = w.folder;
    ok(await put(w.dave, id, "a.md", "A1"));
    expect(await marks(w.as.bob, id)).toEqual({});
    expect((await listed(w.as.bob, id))?.changed_files).toBeUndefined();
    expect(await open(w.as.bob, id)).toEqual({});
    ok(await put(w.dave, id, "a.md", "A2", "A1"));
    ok(await put(w.dave, id, "new.md", "N1"));
    expect(await marks(w.as.bob, id)).toEqual({ "a.md": "updated", "new.md": "new" });
    expect((await listed(w.as.bob, id))?.changed_files).toEqual({ new: 1, updated: 1 });
  });

  it("an empty folder that was opened", async () => {
    const w = await folderWorld();
    const { id } = w.folder;
    expect(await open(w.as.bob, id)).toEqual({});
    ok(await put(w.dave, id, "a.md", "A1"));
    expect(await marks(w.as.bob, id)).toEqual({ "a.md": "new" });
  });

  it("not the member's own saves, for them; for everyone else", async () => {
    const w = await seenByBob();
    await open(w.dave, w.id);
    await open(w.as.carol, w.id);
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    expect(await marks(w.dave, w.id)).toEqual({});
    expect(await marks(w.as.carol, w.id)).toEqual({ "a.md": "updated" });
    expect(await marks(w.as.bob, w.id)).toEqual({ "a.md": "updated" });
  });

  it("an agent's save for the member is marked: they may not have looked", async () => {
    const w = await seenByBob();
    await open(w.dave, w.id);
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    await fx.admin.query(
      `UPDATE project_commits SET author_kind = 'agent' WHERE project_id = $1 AND seq = 3`,
      [w.id],
    );
    expect(await marks(w.dave, w.id)).toEqual({ "a.md": "updated" });
  });

  it.each(["copy", "move"])(
    "a %s from My files is the member's own save (KOBE-1206)",
    async (mode) => {
      const w = await seenByBob();
      await open(w.dave, w.id);
      expect((await workspaceUpload(w.dave, "", "mine.md", "mine")).status).toBe(201);
      const add = `/v1/projects/${w.id}/add-from-my-files`;
      const { files_sha256 } = ok(await w.dave.post(`${add}/preview`, { paths: ["mine.md"] }));
      ok(await w.dave.post(add, { paths: ["mine.md"], mode, files_sha256 }));
      expect(await marks(w.dave, w.id)).toEqual({});
      expect(await marks(w.as.bob, w.id)).toEqual({ "mine.md": "new" });
    },
  );

  it("not a file that is as it was, nor one that only moved, nor a deleted one", async () => {
    const w = await seenByBob();
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    ok(await put(w.dave, w.id, "a.md", "A1", "A2"));
    expect(await marks(w.as.bob, w.id)).toEqual({});
    ok(
      await saveAll(w.dave, w.id, [
        { op: "move", path: "b.md", to: "sub/c.md", base_sha256: sha("B1") },
      ]),
    );
    expect(await marks(w.as.bob, w.id)).toEqual({});
    ok(await put(w.dave, w.id, "sub/c.md", "C2", "B1"));
    expect(await marks(w.as.bob, w.id)).toEqual({ "sub/c.md": "new" });
    ok(await removeFile(w.dave, w.id, "sub/c.md"));
    expect(await marks(w.as.bob, w.id)).toEqual({});
  });

  it("a copy is new, though one file with its contents moved", async () => {
    const w = await seenByBob();
    ok(
      await saveAll(w.dave, w.id, [
        { op: "move", path: "b.md", to: "c.md", base_sha256: sha("B1") },
      ]),
    );
    ok(await put(w.dave, w.id, "d.md", "B1"));
    expect(Object.values(await marks(w.as.bob, w.id))).toEqual(["new"]);
  });

  it("says updated when retention dropped what the member saw, and marks what nobody can say who saved", async () => {
    const w = await seenByBob();
    await open(w.dave, w.id);
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    ok(await put(w.dave, w.id, "n.md", "N1"));
    ok(await put(w.as.alice, w.id, "z.md", "Z1"));
    await fx.admin.query(`UPDATE project_commits SET parent_id = NULL WHERE project_id = $1`, [
      w.id,
    ]);
    await fx.admin.query(`DELETE FROM project_commits WHERE project_id = $1 AND seq < 5`, [w.id]);
    await fx.admin.query(
      `DELETE FROM project_tree_entries WHERE project_id = $1 AND until_seq <= 5`,
      [w.id],
    );
    expect(await marks(w.as.bob, w.id)).toEqual({
      "a.md": "updated",
      "n.md": "updated",
      "z.md": "updated",
    });
    // Dave's agent may have saved a.md and n.md: one mark too many is better than a change missed.
    expect(await marks(w.dave, w.id)).toEqual({
      "a.md": "updated",
      "n.md": "updated",
      "z.md": "updated",
    });
  });
});

describe("a visit", () => {
  it("keeps its marks for its whole time, writes once, and then they are gone", async () => {
    const w = await seenByBob();
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    expect(await open(w.as.bob, w.id)).toEqual({ "a.md": "updated" });
    const first = await visit(w.bobId, w.id);
    expect(first).toMatchObject({ seen_seq: 2, opened_seq: 3 });
    // Something changes while they are there: marked too, and nothing more is written.
    ok(await put(w.dave, w.id, "b.md", "B2", "B1"));
    expect(await open(w.as.bob, w.id)).toEqual({ "a.md": "updated", "b.md": "updated" });
    expect(await marks(w.as.bob, w.id)).toEqual({ "a.md": "updated", "b.md": "updated" });
    expect(await visit(w.bobId, w.id)).toEqual(first);
    // Afterwards only what came after it was opened.
    await visitEnds(w.bobId, w.id);
    expect(await marks(w.as.bob, w.id)).toEqual({ "b.md": "updated" });
    expect(await open(w.as.bob, w.id)).toEqual({ "b.md": "updated" });
    await visitEnds(w.bobId, w.id);
    expect(await marks(w.as.bob, w.id)).toEqual({});
  });

  it("reading the list or the marks is not opening", async () => {
    const w = await folderWorld();
    await listed(w.as.bob, w.folder.id);
    await marks(w.as.bob, w.folder.id);
    ok(await w.as.bob.get(`/v1/projects/${w.folder.id}/files`));
    expect(await visit(w.people.bob.id, w.folder.id)).toBeUndefined();
  });

  it("opened in two places at once is one visit", async () => {
    const w = await seenByBob();
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    const both = await Promise.all([open(w.as.bob, w.id), open(w.as.bob, w.id)]);
    expect(both).toEqual([{ "a.md": "updated" }, { "a.md": "updated" }]);
    expect(await visit(w.bobId, w.id)).toMatchObject({ seen_seq: 2, opened_seq: 3 });
  });

  it("an archived folder is still marked on its page, and not counted in the list", async () => {
    const w = await seenByBob();
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    ok(await w.as.alice.patch(`/v1/projects/${w.id}`, { archived: true }));
    expect(await marks(w.as.bob, w.id)).toEqual({ "a.md": "updated" });
    const all = ok(await w.as.bob.get("/v1/projects?kind=folder&include_archived=true"));
    expect(JSON.stringify(all)).not.toContain("changed_files");
  });
});

describe("deleting a folder (KOBE-1210)", () => {
  it("removes every member's visits of it, and only those", async () => {
    const w = await folderWorld();
    const { id } = w.folder;
    const other = ok(await w.as.alice.post("/v1/projects", { name: "Other", kind: "folder" }));
    for (const b of [w.as.alice, w.as.bob]) {
      await open(b, id);
      await open(b, other.id as string);
    }
    const project = `/v1/projects/${w.project.id}/folders/${id}`;
    ok(await w.as.alice.request("PUT", project, {}));
    // It is used in a project: refused until that is confirmed, and the visits stay.
    expect((await w.as.alice.request("DELETE", `/v1/projects/${id}`)).status).toBe(409);
    expect(await visit(w.people.bob.id, id)).toBeDefined();
    const { revision } = ok(await w.as.alice.get(`/v1/projects/${id}/used-in`));
    ok(await w.as.alice.request("DELETE", `/v1/projects/${id}?confirmed_use=${revision}`));
    expect(await visit(w.people.alice.id, id)).toBeUndefined();
    expect(await visit(w.people.bob.id, id)).toBeUndefined();
    expect(await visit(w.people.bob.id, other.id as string)).toBeDefined();
  });
});

describe("a first opening while it is being deleted", () => {
  it.each([
    ["the folder", "DELETE FROM projects WHERE team_id = $1 AND id = $2"],
    ["the membership", "DELETE FROM team_members WHERE team_id = $1 AND user_id = $2"],
  ])("answers 404: %s", async (what, remove) => {
    const w = await folderWorld();
    const { id } = w.folder;
    const client = new pg.Client({ connectionString: fx.database.adminUrl });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(remove, [w.team, what === "the folder" ? id : w.people.bob.id]);
      const answer = w.as.bob.post(`/v1/projects/${id}/opened`, {});
      await waitingFor(1);
      await client.query("COMMIT");
      const res = await answer;
      expect(res.status, JSON.stringify(res.json)).toBe(404);
    } finally {
      await client.end();
    }
  });
});

describe("whose it is", () => {
  it("nobody but the member can read it, through any route", async () => {
    const w = await seenByBob();
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    await fx.admin.query(
      `UPDATE folder_visits SET opened_at = '2001-02-03T04:05:06Z' WHERE user_id = $1`,
      [w.bobId],
    );
    const site = await fx.person("site");
    await fx.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [site.id]);
    const siteAdmin = browserFor(site, w.team);
    // The admins' own answers are about themselves: they never opened it.
    expect(await marks(w.as.admin, w.id)).toEqual({});
    expect((await listed(w.as.admin, w.id))?.changed_files).toBeUndefined();
    const aboutBob = ok(await w.as.admin.get(`/v1/projects/${w.id}/changes?user_id=${w.bobId}`));
    expect(aboutBob).toEqual({ files: [] });
    for (const [method, path] of [
      ["GET", "changes"],
      ["POST", "opened"],
    ] as const) {
      const res = await siteAdmin.request(
        method,
        `/v1/projects/${w.id}/${path}`,
        method === "POST" ? {} : undefined,
      );
      // Refused as anyone outside the Workspace is.
      expect([403, 404, 409]).toContain(res.status);
      expect(res.json).not.toHaveProperty("files");
    }
    // Every route that reads, asked about this folder and this member: none gives the time away.
    const app = createApp(fx.replica(0).deps);
    const paths = new Set(
      app.routes
        .filter(
          (r) => r.method === "GET" && r.path.startsWith("/v1/") && !/stream|events/.test(r.path),
        )
        .map((r) =>
          r.path
            .replace(/:user_?id(\{[^}]*\})?/gi, w.bobId)
            .replace(/:[a-z_]+(\{[^}]*\})?/gi, w.id)
            .replace(/\*/g, "x"),
        ),
    );
    expect(paths.size).toBeGreaterThan(100);
    let answered = 0;
    for (const browser of [w.as.admin, siteAdmin]) {
      for (const path of paths) {
        const res = await browser.get(path);
        if (res.status === 200) answered += 1;
        const text = JSON.stringify(res.json ?? null);
        expect(text, path).not.toContain("2001-02-03");
        expect(text, path).not.toMatch(/opened_seq|seen_seq|folder_visits/);
      }
    }
    expect(answered).toBeGreaterThan(30);
    const { rows } = await fx.admin.query(
      `SELECT 1 FROM audit_log WHERE action ILIKE '%visit%' OR action ILIKE '%opened%'`,
    );
    expect(rows).toEqual([]);
  }, 60_000);

  it("an agent reads no marks and opens nothing for its member", async () => {
    const w = await seenByBob();
    ok(await put(w.dave, w.id, "a.md", "A2", "A1"));
    const before = await visit(w.bobId, w.id);
    const runId = await fx.run(w.team, w.people.bob);
    const { rows } = await fx.admin.query<{ thread_id: string }>(
      `SELECT thread_id FROM runs WHERE id = $1`,
      [runId],
    );
    const asAgent = (method: string, path: string) =>
      fx.replica(0).app.request(
        `http://kaiju.test${path}`,
        { method, headers: { "x-kaiju-team": w.team } },
        delegationEnv({
          userId: w.bobId,
          teamId: w.team,
          runId,
          threadId: rows[0]?.thread_id ?? "",
          toolCallId: "call-1",
        }),
      );
    for (const [method, path] of [
      ["GET", "changes"],
      ["POST", "opened"],
    ] as const) {
      const res = await asAgent(method, `/v1/projects/${w.id}/${path}`);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("member_session_required");
    }
    const list = await asAgent("GET", "/v1/projects?kind=folder");
    expect(list.status).toBe(200);
    expect(await list.text()).not.toContain("changed_files");
    expect(await visit(w.bobId, w.id)).toEqual(before);
  });

  it("not for a project, nor for someone of another Workspace", async () => {
    const w = await folderWorld();
    const other = await folderWorld();
    expect((await w.as.alice.post(`/v1/projects/${w.project.id}/opened`, {})).status).toBe(404);
    expect((await w.as.alice.get(`/v1/projects/${w.project.id}/changes`)).status).toBe(404);
    expect((await other.as.admin.post(`/v1/projects/${w.folder.id}/opened`, {})).status).toBe(404);
    const { rows } = await fx.admin.query(`SELECT 1 FROM folder_visits WHERE team_id IN ($1, $2)`, [
      w.team,
      other.team,
    ]);
    expect(rows).toEqual([]);
    // Nor from the code itself.
    await withTeam(fx.db, w.team, async (tx) => {
      await openFolder(tx, { teamId: w.team, userId: w.daveId }, w.project.id);
      const none = await tx.execute(sql`SELECT 1 FROM folder_visits WHERE team_id = ${w.team}`);
      expect(none.rows).toEqual([]);
    });
  });
});
