import {
  folderPreviewSchema,
  commitFromProposalResponseSchema,
  projectFileSchema,
  projectFilesResponseSchema,
  projectHistoryResponseSchema,
  projectListResponseSchema,
  projectSaveConflictSchema,
  projectSaveRequestSchema,
  projectSaveResponseSchema,
  projectSchema,
  projectUploadSchema,
} from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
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
    await expectContract(fake, projectSchema, "POST", "/v1/projects/from-folder", {
      name: "Hiring",
    });
    await expectContract(
      fake,
      folderPreviewSchema,
      "GET",
      "/v1/projects/from-folder/preview?path=docs&kind=folder",
    );
    for (const [path, body] of [
      ["/v1/projects/from-folder", { name: "Docs", path: "docs", kind: "folder" }],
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

  it("fails on a deliberate drift", async () => {
    const fake = new FakeKaiju();
    fake.addProject("Budget");
    const { body } = await call(fake, "GET", "/v1/projects");
    const list = body as { projects: Record<string, unknown>[] };
    const projects = list.projects.map((p) => ({ ...p, my_role: "admin" }));
    expect(projectListResponseSchema.safeParse({ projects }).success).toBe(false);
  });
});
