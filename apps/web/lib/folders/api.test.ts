import { describe, expect, it } from "vitest";
import { cleanFolder, createFoldersApi, describeFolderError } from "./api";

const answering = (status: number, body: unknown) => {
  const urls: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    urls.push(String(input));
    return Response.json(body, { status });
  };
  return { api: createFoldersApi("t-1", fetchFn), urls };
};

describe("the shared folders API (KOBE-1204)", () => {
  it("keeps only folders, whatever the server lists", async () => {
    const { api, urls } = answering(200, {
      projects: [{ id: "a", kind: "folder" }, { id: "b", kind: "project" }, { id: "c" }],
    });
    const res = await api.list(true);
    expect(res.ok && res.data.map((f) => f.id)).toEqual(["a"]);
    expect(urls).toEqual(["/v1/projects?kind=folder&include_archived=true"]);
  });

  it("refuses names that are repeated or not allowed before uploading anything", async () => {
    const { api, urls } = answering(500, {});
    const f = (name: string) => new File(["x"], name);
    const twice = await api.addFiles("f", [f("a.md"), f("a.md")], "");
    expect(!twice.ok && twice.error.message).toMatch(/a\.md was chosen twice/);
    const bad = await api.addFiles("f", [f("a.md")], "..");
    expect(!bad.ok && bad.error.message).toMatch(/can't be used/);
    expect(urls).toEqual([]);
  });

  it("saves nothing when an upload is refused", async () => {
    const { api, urls } = answering(413, { code: "file_too_large", message: "Too large." });
    const res = await api.addFiles("f", [new File(["x"], "a.md")], "");
    expect(!res.ok && res.error.message).toBe("Too large.");
    expect(urls).toEqual(["/v1/projects/f/uploads?path=a.md"]);
  });

  it("cleans a typed folder", () => {
    expect(cleanFolder(" /docs // 2027/ ")).toBe("docs/2027");
    expect(cleanFolder("  ")).toBe("");
  });

  it("speaks of folders, and keeps a legal hold's own words", () => {
    const e = (status: number, code: string) => ({ status, code, message: "own words" });
    expect(describeFolderError(e(403, "forbidden"))).toBe(
      "You can read this folder, not change it.",
    );
    expect(describeFolderError(e(409, "forbidden"))).toBe("own words");
    expect(describeFolderError(e(409, "last_owner"))).toMatch(/shared folder/);
  });
});
