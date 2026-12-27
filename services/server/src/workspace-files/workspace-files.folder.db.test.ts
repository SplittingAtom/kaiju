import { describe, expect, it } from "vitest";
import {
  WORKSPACE_FOLDER_PLACEHOLDER,
  workspaceFileErrorSchema,
  workspaceFolderCreateResponseSchema,
  workspaceListResponseSchema,
} from "@kaiju/protocol";
import { OPERATION_LIMITS } from "../operation-limits.js";
import { expectRateLimited, fillLimit } from "../testing/operation-limits.js";
import { TestBrowser } from "../testing/browser.js";
import { PUBLIC_URL } from "../testing/event-stream-fixture.js";
import {
  app,
  auditRows,
  browserFor,
  fx,
  seed,
  sha,
  useWorkspaceFilesWorld,
  world,
  type World,
} from "./workspace-files.test-helpers.js";

useWorkspaceFilesWorld();

/** New folder (KOBE-1133): the Workspace Rail's My Files header. */
function newFolder(b: TestBrowser, folder: string | undefined, name: string) {
  return b.post(
    "/v1/workspace/files/folder",
    folder === undefined ? { name } : { path: folder, name },
  );
}

async function livePaths(w: World, userId = w.alice.id) {
  const { rows } = await fx.admin.query<{ path: string }>(
    `SELECT path FROM workspace_files WHERE team_id = $1 AND user_id = $2 AND NOT deleted ORDER BY path`,
    [w.team, userId],
  );
  return rows.map((r) => r.path);
}

const codeOf = (res: { json: unknown }) => workspaceFileErrorSchema.parse(res.json).code;

describe("POST /v1/workspace/files/folder (New folder)", () => {
  it("creates an empty folder kept by a placeholder file, a server write, audited", async () => {
    const w = await world();
    const res = await newFolder(w.a, undefined, "Reports");
    expect(res.status, res.text).toBe(201);
    expect(workspaceFolderCreateResponseSchema.parse(res.json)).toEqual({ path: "Reports" });
    expect(await livePaths(w)).toEqual([`Reports/${WORKSPACE_FOLDER_PLACEHOLDER}`]);
    const { rows } = await fx.admin.query<{ origin: string; size: string; sha256: string }>(
      `SELECT origin, size, sha256 FROM workspace_files WHERE team_id = $1 AND user_id = $2`,
      [w.team, w.alice.id],
    );
    expect(rows[0]).toMatchObject({ origin: "server", sha256: sha(Buffer.alloc(0)) });
    expect(Number(rows[0]?.size)).toBe(0);
    // The listing shows the folder at the top level, and the folder opens (it is not empty).
    const top = workspaceListResponseSchema.parse((await w.a.get("/v1/workspace/files")).json);
    expect(top.entries.map((e) => [e.name, e.type])).toEqual([["Reports", "dir"]]);
    expect((await w.a.get("/v1/workspace/files?path=Reports")).status).toBe(200);
    expect(await auditRows(w.team, "workspace.folder_created")).toEqual([{ userId: w.alice.id }]);
    expect(await auditRows(w.team, "workspace.file_uploaded")).toEqual([]);
  });

  it("creates a folder inside another, and inside a folder that does not exist yet", async () => {
    const w = await world();
    await seed(w, w.alice, "docs/a.txt", "a");
    expect((await newFolder(w.a, "docs", "drafts")).json).toEqual({ path: "docs/drafts" });
    expect((await newFolder(w.a, "new/deep", "x")).json).toEqual({ path: "new/deep/x" });
    expect(await livePaths(w)).toEqual([
      "docs/a.txt",
      `docs/drafts/${WORKSPACE_FOLDER_PLACEHOLDER}`,
      `new/deep/x/${WORKSPACE_FOLDER_PLACEHOLDER}`,
    ]);
  });

  it("never overwrites: a file or folder of that name, or a file in the way, is already_exists", async () => {
    const w = await world();
    await seed(w, w.alice, "a/b.txt", "b");
    await seed(w, w.alice, "flat", "f");
    for (const [folder, name] of [
      ["", "a"], // a folder with that name
      ["a", "b.txt"], // a file with that name
      ["flat", "x"], // a file where the parent would go
    ] as const) {
      const res = await newFolder(w.a, folder, name);
      expect(res.status, `${folder}/${name}`).toBe(409);
      expect(codeOf(res)).toBe("already_exists");
    }
    expect((await newFolder(w.a, undefined, "once")).status).toBe(201);
    expect((await newFolder(w.a, undefined, "once")).status).toBe(409);
    expect(await livePaths(w)).toEqual(["a/b.txt", "flat", `once/${WORKSPACE_FOLDER_PLACEHOLDER}`]);
  });

  it("validates the name and parent like an upload: no traversal, separators or control characters", async () => {
    const w = await world();
    for (const [folder, name] of [
      [undefined, ".."],
      [undefined, "."],
      [undefined, "a/b"],
      [undefined, "a\\b"],
      [undefined, "tab\there"],
      [undefined, ""],
      [undefined, "x".repeat(256)],
      ["../up", "x"],
      ["/abs", "x"],
      ["a//b", "x"],
      ["y".repeat(1020), "long"], // the whole path over 1024 bytes
    ] as const) {
      const res = await newFolder(w.a, folder, name);
      expect(res.status, `${folder}/${name}`).toBe(400);
      expect(codeOf(res)).toBe("invalid_path");
    }
    const extra = await w.a.post("/v1/workspace/files/folder", { name: "x", other: 1 });
    expect(extra.status).toBe(400);
    expect(await livePaths(w)).toEqual([]);
  });

  it("refuses the agent-internal folder and the server-owned areas, thread uploads included", async () => {
    const w = await world();
    for (const [folder, name, status, code] of [
      [undefined, ".kaiju", 400, "invalid_path"],
      [".kaiju", "s", 400, "invalid_path"],
      [".kobe", "s", 400, "invalid_path"],
      [undefined, "uploads", 403, "read_only"],
      [undefined, "projects", 403, "read_only"],
      ["uploads", "mine", 403, "read_only"], // a drop is a file, never a folder
      ["uploads/0b7f3c1e-2d4a-4e5b-8c6d-7e8f9a0b1c2d", "x", 403, "read_only"],
      ["projects", "p", 403, "read_only"],
      ["projects/p", "x", 403, "read_only"], // not checked out
    ] as const) {
      const res = await newFolder(w.a, folder, name);
      expect(res.status, `${folder}/${name}`).toBe(status);
      expect(codeOf(res)).toBe(code);
    }
    expect(await livePaths(w)).toEqual([]);
  });

  it("stays in the caller's own workspace: never a teammate's, never another team's", async () => {
    const w = await world();
    const other = await world();
    expect((await newFolder(w.b, undefined, "Bobs")).status).toBe(201);
    // Alice's workspace has no Bobs folder: her own create succeeds alongside his.
    expect((await newFolder(w.a, undefined, "Bobs")).status).toBe(201);
    expect(await livePaths(w, w.bob.id)).toEqual([`Bobs/${WORKSPACE_FOLDER_PLACEHOLDER}`]);
    const res = await newFolder(browserFor(w.alice, other.team), undefined, "x");
    expect(res.status).toBe(409);
    expect((res.json as { code: string }).code).toBe("team_mismatch");
    const stray = new TestBrowser(app, PUBLIC_URL);
    expect((await stray.post("/v1/workspace/files/folder", { name: "x" })).status).toBe(401);
  });

  it("shares the upload limit (KOBE-813)", async () => {
    const w = await world();
    const limit = OPERATION_LIMITS.upload;
    await fillLimit(fx.admin, limit, w.alice.id);
    expectRateLimited(await newFolder(w.a, undefined, "limited"), limit);
    expect(await livePaths(w)).toEqual([]);
  });
});
