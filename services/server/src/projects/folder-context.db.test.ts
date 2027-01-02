import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { delegationEnv } from "../kaiju-mcp/delegation.js";
import { RunFixture } from "../testing/run-fixture.js";

/** KOBE-1208 (AT5, AT8): `run.start.folders`, what a run is told about its shared folders. */
const f = new RunFixture();
const CAPS = ["skill_bundles", "attached_folders"];

beforeAll(() => f.setup({ startTimeoutMs: 5_000, runMaxBytes: 256 * 1024 }));
afterAll(() => f.teardown());

type World = Awaited<ReturnType<RunFixture["world"]>>;

async function folder(w: World, name: string, more: Record<string, unknown> = {}) {
  const res = await w.owner.browser.post("/v1/projects", { name, kind: "folder", ...more });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as { id: string; slug: string };
}

describe("run.start.folders (KOBE-1208)", () => {
  it("lists them with name, description, path and the member's access, fresh at each run", async () => {
    const w = await f.world();
    const marked = await folder(w, "Handbook", { description: "How we work" });
    const own = await folder(w, "Research");
    expect(
      (await w.owner.browser.request("PUT", `/v1/projects/${marked.id}/attach-to-new`, {})).status,
    ).toBe(200);
    const threadId = await f.thread(w.owner);
    await w.owner.browser.request("PUT", `/v1/threads/${threadId}/folders/${own.id}`, {});
    const ws = await f.connect(w, 0, CAPS);
    const first = await f.message(w.owner, threadId, "one");
    const start = await ws.started(first);
    expect(start.folders).toEqual([
      {
        name: "Handbook",
        description: "How we work",
        mount: `/workspace/projects/${marked.slug}`,
        access: "write",
      },
      {
        name: "Research",
        description: "",
        mount: `/workspace/projects/${own.slug}`,
        access: "write",
      },
    ]);
    expect(start.message).toBe("one");
    ws.reply(start, "ok");
    await f.until(w.team, first, "completed");

    // Archived and detached since: the next run is told.
    const used = await w.owner.browser.get(`/v1/projects/${marked.id}/used-in`);
    const archived = { archived: true, confirmed_use: used.json.revision as string };
    await w.owner.browser.patch(`/v1/projects/${marked.id}`, archived);
    await w.owner.browser.request("DELETE", `/v1/threads/${threadId}/folders/${own.id}`);
    const second = await f.message(w.owner, threadId, "two");
    const next = await ws.started(second);
    expect(next.folders).toEqual([
      expect.objectContaining({ name: "Handbook", access: "read", archived: true }),
    ]);
  });

  it("tells the agent a marked folder is too large to be there, apart from too many folders", async () => {
    const w = await f.world();
    const big = await folder(w, "Big");
    await w.owner.browser.request("PUT", `/v1/projects/${big.id}/attach-to-new`, {});
    const threadId = await f.thread(w.owner);
    await f.fx.admin.query(
      `INSERT INTO project_files (team_id, project_id, path, size_bytes, sha256, mime_type, blob_ref, added_by)
       SELECT $1, $2, g || '.bin', 52428800, repeat('a', 64), 'text/plain', 'x', $3
         FROM generate_series(1, 42) g`,
      [w.team, big.id, w.owner.id],
    );
    const ws = await f.connect(w, 0, CAPS);
    const start = await ws.started(await f.message(w.owner, threadId, "x"));
    expect(start.folders).toEqual([
      expect.objectContaining({ name: "Big", unavailable: "marked_size" }),
    ]);
  });

  it("tries a failed update of the files once more, then tells the agent they may be old", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const mounts = f.fx.replica(0).deps.projectMounts;
    const update = vi.spyOn(mounts, "reconcileUser");
    const run = async (...results: boolean[]) => {
      for (const ok of results) update.mockResolvedValueOnce(ok);
      const runId = await f.message(w.owner, threadId, "x");
      const start = await ws.started(runId);
      ws.reply(start, "ok");
      await f.until(w.team, runId, "completed");
      return start;
    };
    try {
      expect((await run(false, true)).shared_files_stale).toBeUndefined();
      expect(update).toHaveBeenCalledTimes(2);
      // Each try waits for a busy workspace only shortly: the run must not.
      const options = { lockTimeout: "2500ms" };
      expect(update.mock.calls.map((call) => call[2])).toEqual([options, options]);
      expect((await run(false, false)).shared_files_stale).toBe(true);
      expect((await run(true)).shared_files_stale).toBeUndefined();
    } finally {
      update.mockRestore();
    }
    const old = await f.world();
    const failing = vi.spyOn(mounts, "reconcileUser").mockResolvedValue(false);
    try {
      const plain = await f.connect(old, 0);
      const start = await plain.started(await f.message(old.owner, await f.thread(old.owner), "x"));
      expect(start.shared_files_stale).toBeUndefined();
    } finally {
      failing.mockRestore();
    }
  });

  it("an agent can't attach, detach, mark, share or copy for its member, though the route exists (SE4, AT6)", async () => {
    const w = await f.world();
    const mine = await folder(w, "Research");
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const runId = await f.message(w.owner, threadId, "x");
    await ws.started(runId);
    const project = await w.owner.browser.post("/v1/projects", { name: "P" });
    const projectId = (project.json as { id: string }).id;
    const asAgent = (method: string, path: string, body?: unknown) =>
      f.fx.replica(0).app.request(
        `http://kaiju.test${path}`,
        {
          method,
          headers: { "content-type": "application/json", "x-kaiju-team": w.team },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        delegationEnv({
          userId: w.owner.id,
          teamId: w.team,
          runId,
          threadId,
          toolCallId: "call-1",
        }),
      );
    // The delegated session itself works: reading is the member's own right.
    expect((await asAgent("GET", `/v1/threads/${threadId}/folders`)).status).toBe(200);
    for (const [method, path, body] of [
      ["PUT", `/v1/projects/${mine.id}/attach-to-new`, {}],
      ["DELETE", `/v1/projects/${mine.id}/attach-to-new`],
      ["PUT", `/v1/threads/${threadId}/folders/${mine.id}`, {}],
      ["DELETE", `/v1/threads/${threadId}/folders/${mine.id}`],
      ["PUT", `/v1/projects/${projectId}/folders/${mine.id}`, {}],
      ["DELETE", `/v1/projects/${projectId}/folders/${mine.id}`],
      ["POST", "/v1/threads", { folder_ids: [mine.id] }],
      // KOBE-1210: nor change, archive, unarchive or delete the folder, or its people.
      ["PATCH", `/v1/projects/${mine.id}`, { edit_access: "contributors" }],
      ["PATCH", `/v1/projects/${mine.id}`, { archived: true }],
      ["PATCH", `/v1/projects/${mine.id}`, { archived: false }],
      ["DELETE", `/v1/projects/${mine.id}`],
      ["POST", `/v1/projects/${mine.id}/members`, { user_id: w.owner.id }],
      ["POST", `/v1/projects/${mine.id}/owner`, { user_id: w.owner.id }],
      ["PATCH", `/v1/projects/${mine.id}/members/${w.owner.id}`, { role: "editor" }],
      ["DELETE", `/v1/projects/${mine.id}/members/${w.owner.id}`],
      ["POST", "/v1/threads", { marked_folder_ids: [] }],
      // KOBE-1205: nor share a folder of My files or copy a project to a shared folder.
      ["POST", "/v1/projects/from-folder", { path: "docs", name: "X", kind: "folder" }],
      ["POST", "/v1/projects/from-folder", { path: "docs", name: "X" }],
      ["GET", "/v1/projects/from-folder/preview?path=docs"],
      ["POST", `/v1/projects/${projectId}/copy-to-folder`, { name: "X" }],
      // KOBE-1206: nor add files of My files to one.
      ["POST", `/v1/projects/${mine.id}/add-from-my-files`, { paths: ["a.md"], mode: "copy" }],
      ["POST", `/v1/projects/${mine.id}/add-from-my-files/preview`, { paths: ["a.md"] }],
      // KOBE-1213: nor accept what it proposed itself.
      [
        "POST",
        `/v1/projects/${mine.id}/commits/from-proposal`,
        { thread_id: threadId, proposal_id: randomUUID() },
      ],
    ] as const) {
      const res = await asAgent(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("member_session_required");
    }
  });

  it("is left out without folders and for an agent that does not know the field", async () => {
    const w = await f.world();
    const plain = await f.connect(w, 0, CAPS);
    expect(
      (await plain.started(await f.message(w.owner, await f.thread(w.owner), "x"))).folders,
    ).toBeUndefined();

    const other = await f.world();
    const mine = await folder(other, "Research");
    const threadId = await f.thread(other.owner);
    await other.owner.browser.request("PUT", `/v1/threads/${threadId}/folders/${mine.id}`, {});
    const old = await f.connect(other, 0);
    expect(
      (await old.started(await f.message(other.owner, threadId, "x"))).folders,
    ).toBeUndefined();
  });
});
