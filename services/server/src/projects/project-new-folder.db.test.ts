import { describe, expect, it } from "vitest";
import { WORKSPACE_FOLDER_PLACEHOLDER } from "@kaiju/protocol";
import { audits, projectUpload, rows, settle, world } from "../testing/project-commits-fixture.js";
import type { TestBrowser } from "../testing/browser.js";

/**
 * New folder (KOBE-1133) inside a project folder: only in the caller's own checkout (KOBE-579
 * CM3), as every other write of the Files routes. Readers cannot check out, so never there.
 */

const newFolder = (b: TestBrowser, folder: string, name: string) =>
  b.post("/v1/workspace/files/folder", { path: folder, name });

describe("POST /v1/workspace/files/folder in a project folder", () => {
  it("is read-only without a checkout and for readers; allowed in the caller's checkout", async () => {
    const w = await world();
    const { id, slug } = w.project;
    await projectUpload(w.as.alice, id, "readme.md", "hi");
    const folder = `projects/${slug}`;

    // Mounted but not checked out: read-only, for the editor and the reader alike.
    for (const who of [w.as.bob, w.as.carol]) {
      expect((await who.post("/v1/threads", { project_id: id })).status).toBe(201);
    }
    await settle();
    for (const who of [w.as.bob, w.as.carol]) {
      const res = await newFolder(who, folder, "notes");
      expect(res.status).toBe(403);
      expect((res.json as { code: string }).code).toBe("read_only");
    }
    // A reader cannot check the project out, so the folder stays read-only for her.
    expect((await w.as.carol.post(`/v1/projects/${id}/checkout`, {})).status).toBe(403);
    expect((await newFolder(w.as.carol, folder, "notes")).status).toBe(403);

    // The editor's own checkout takes the folder; the project root itself never does.
    expect((await w.as.bob.post(`/v1/projects/${id}/checkout`, {})).status).toBe(200);
    const made = await newFolder(w.as.bob, folder, "notes");
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json).toEqual({ path: `${folder}/notes` });
    expect([...(await rows(w.team, w.people.bob.id, slug)).keys()].sort()).toEqual([
      `notes/${WORKSPACE_FOLDER_PLACEHOLDER}`,
      "readme.md",
    ]);
    expect((await newFolder(w.as.bob, "projects", slug)).status).toBe(403);
    // Carol's workspace is untouched.
    expect([...(await rows(w.team, w.people.carol.id, slug)).keys()]).toEqual(["readme.md"]);
    expect(await audits(w.team, "workspace.folder_created")).toHaveLength(1);
  });
});
