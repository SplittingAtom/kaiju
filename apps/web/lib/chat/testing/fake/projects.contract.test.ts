import {
  folderPreviewSchema,
  commitFromProposalResponseSchema,
  projectFileSchema,
  projectFilesResponseSchema,
  projectHistoryResponseSchema,
  projectListResponseSchema,
  addFromMyFilesPreviewSchema,
  addFromMyFilesRequestSchema,
  addFromMyFilesResponseSchema,
  namesTakenSchema,
  projectSaveConflictSchema,
  projectSaveRequestSchema,
  projectSaveResponseSchema,
  projectSchema,
  projectUploadSchema,
} from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { filesHash } from "./direct-saves";
import { FakeKaiju } from "../fake-kaiju";
import { call, expectContract } from "./contract";

describe("fake projects area: answers parse with the protocol (KOBE-717)", () => {
  it("lists projects, their files and history; imports; commits a proposal", async () => {
    const fake = new FakeKaiju();
    const id = fake.addProject("Budget");
    fake.projectFiles.set(id, ["plan.md"]);
    fake.projectHeads.set(id, { seq: 2, files: new Map([["plan.md", "x"]]) });
    await expectContract(fake, projectListResponseSchema, "GET", "/v1/projects");
    await expectContract(fake, projectFilesResponseSchema, "GET", `/v1/projects/${id}/files`);
    await expectContract(fake, projectFileSchema, "POST", `/v1/projects/${id}/files/import`, {
      name: "notes.md",
      folder: "",
    });
    await expectContract(fake, projectHistoryResponseSchema, "GET", `/v1/projects/${id}/commits`);
    await expectContract(
      fake,
      commitFromProposalResponseSchema,
      "POST",
      `/v1/projects/${id}/commits/from-proposal`,
      {},
    );
    const none = await filesHash([]);
    await expectContract(fake, projectSchema, "POST", "/v1/projects/from-folder", {
      name: "Hiring",
      path: "hiring",
      files_sha256: none,
    });
    await expectContract(
      fake,
      folderPreviewSchema,
      "GET",
      "/v1/projects/from-folder/preview?path=docs&kind=folder",
    );
    for (const [path, body] of [
      [
        "/v1/projects/from-folder",
        { name: "Docs", path: "docs", kind: "folder", files_sha256: none },
      ],
      [`/v1/projects/${id}/copy-to-folder`, { name: "Copy" }],
    ] as const) {
      await expectContract(fake, projectSchema, "POST", path, body);
    }
  });

  it("saves directly: uploads, one version per save, conflicts (KOBE-1203)", async () => {
    const fake = new FakeKaiju();
    const { id } = fake.addDirectProject("Notes");
    await expectContract(fake, projectListResponseSchema, "GET", "/v1/projects");
    const stage = await fake.fetch(`/v1/projects/${id}/uploads?path=a.md`, {
      method: "POST",
      headers: { "x-kaiju-team": fake.teamId },
      body: new TextEncoder().encode("A"),
    });
    const upload = projectUploadSchema.parse(await stage.json());
    const body = {
      changes: [
        { op: "put", path: "a.md", base_sha256: null, content: { from: "upload", ...upload } },
      ],
    };
    projectSaveRequestSchema.parse(body);
    await expectContract(fake, projectSaveResponseSchema, "POST", `/v1/projects/${id}/save`, body);
    await expectContract(fake, projectFilesResponseSchema, "GET", `/v1/projects/${id}/files`);
    const again = await call(fake, "POST", `/v1/projects/${id}/save`, body);
    expect(again.status).toBe(409);
    expect(projectSaveConflictSchema.parse(again.body).conflicts[0]?.reason).toBe("name_taken");
  });

  it("adds files of My files: what it holds, taken names, one version (KOBE-1206)", async () => {
    const fake = new FakeKaiju();
    const { id } = fake.addSharedFolder("Brand");
    fake.workspaceFiles.set("a.md", new TextEncoder().encode("mine"));
    fake.workspaceFiles.set("projects/brand/a.md", new TextEncoder().encode("theirs"));
    const path = `/v1/projects/${id}/add-from-my-files`;
    const target = { paths: ["a.md"] };
    const files_sha256 = await filesHash(["a.md"]);
    await expectContract(fake, addFromMyFilesPreviewSchema, "POST", `${path}/preview`, target);
    const open = await call(fake, "POST", path, { ...target, mode: "move", files_sha256 });
    expect([open.status, namesTakenSchema.parse(open.body).taken[0]?.suggestion]).toEqual([
      409,
      "a-2.md",
    ]);
    const body = {
      ...target,
      mode: "move",
      files_sha256,
      choices: [{ source: "a.md", name: "a-2.md" }],
    };
    addFromMyFilesRequestSchema.parse(body);
    await expectContract(fake, addFromMyFilesResponseSchema, "POST", path, body);
  });

  it("fails on a deliberate drift", async () => {
    const fake = new FakeKaiju();
    fake.addProject("Budget");
    const { body } = await call(fake, "GET", "/v1/projects");
    const list = body as { projects: Record<string, unknown>[] };
    const projects = list.projects.map((p) => ({ ...p, my_role: "admin" }));
    expect(projectListResponseSchema.safeParse({ projects }).success).toBe(false);
  });
});
