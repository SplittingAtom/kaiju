// @vitest-environment happy-dom
/** Files of a shared folder that is not in the member's sandbox (KOBE-1204). */
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createFilesApi } from "../../lib/files/api";
import { useDirectFilesApi } from "../projects/use-direct-files";
import { useWorkspaceProjects, WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { routedFetch, TEAM, wireProject } from "../projects/workspace-testing";
import { useProjectHeads } from "./project-heads";

const FOLDERS = "GET /v1/projects?kind=folder&include_archived=true";
const READ = "GET /v1/workspace/file?path=projects%2Flegal%2Fsub%2Fterms.html";
const routes = (): Parameters<typeof routedFetch>[0] => ({
  "GET /v1/projects": [200, { projects: [wireProject("budget")] }],
  "GET /v1/me/checkouts": [200, { checkouts: [] }],
  [FOLDERS]: [200, { projects: [wireProject("legal", { kind: "folder" })] }],
  "GET /v1/projects/p-legal/commits": [
    200,
    { commits: [{ id: "c-7", seq: 7 }], next_before: null },
  ],
  "GET /v1/projects/p-legal/commits/7/files/sub/terms.html": [200, { hello: "latest" }],
});
afterEach(cleanup);

async function heads(table = routes(), ready = true) {
  const { fetchFn, calls } = routedFetch(table);
  const api = createFilesApi(TEAM, fetchFn);
  const { result } = renderHook(
    () => ({ api: useProjectHeads(useDirectFilesApi(api)), projects: useWorkspaceProjects() }),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <WorkspaceProjectsProvider teamId={TEAM} fetchFn={fetchFn}>
          {children}
        </WorkspaceProjectsProvider>
      ),
    },
  );
  if (ready) {
    result.current.projects?.ensure();
    await waitFor(() => expect(result.current.projects?.foldersStatus).toBe("ready"));
  }
  return { api: result.current.api, calls };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const PATH = "projects/legal/sub/terms.html";

describe("useProjectHeads for shared folders (KOBE-1204)", () => {
  it("reads, downloads and frames the latest version when the sandbox has no copy", async () => {
    const { api } = await heads();
    const read = await api.read(PATH, 1000);
    expect(read.ok && text(read.data.bytes)).toContain("latest");
    const down = await api.download(PATH);
    expect(down.ok && text(down.data)).toContain("latest");
    expect(api.frameUrl?.(PATH)).toContain("/v1/projects/p-legal/commits/7/frame");
  });

  it("finds the folder when the page has not read its folders yet (a tab after a reload)", async () => {
    const { api } = await heads(routes(), false);
    expect((await api.read(PATH, 1000)).ok).toBe(true);
  });

  it("uses the member's own copy when there is one, and never does this for a project", async () => {
    const { api, calls } = await heads({ ...routes(), [READ]: [200, { mine: true }] });
    const read = await api.read(PATH, 1000);
    expect(read.ok && text(read.data.bytes)).toContain("mine");
    expect(api.frameUrl?.(PATH)).toBeUndefined();
    expect((await api.read("projects/budget/a.md", 1000)).ok).toBe(false);
    expect(calls.some((c) => c.url.includes("/commits"))).toBe(false);
  });
});

it("serves a page saved in the folder from its new version, and lists again after a write", async () => {
  const table = routes();
  const LIST = "GET /v1/projects/p-legal/files";
  const file = (sha: string) => ({
    path: "sub/terms.html",
    size_bytes: 1,
    sha256: sha,
    added_at: "2026-11-01T10:00:00Z",
  });
  Object.assign(table, {
    [LIST]: [200, { files: [file("a".repeat(64))] }],
    "POST /v1/projects/p-legal/uploads?path=sub%2Fterms.html": [
      201,
      { upload_id: "u", sha256: "b".repeat(64), size_bytes: 1 },
    ],
    "POST /v1/projects/p-legal/save": [200, { status: "saved", seq: 8, files: [] }],
  });
  const { api } = await heads(table);
  await api.read(PATH, 1000);
  const version = async () => {
    const res = await api.list("projects/legal/sub");
    return res.ok ? res.data.entries[0]?.sha256 : undefined;
  };
  expect(await version()).toBe("a".repeat(64));
  Object.assign(table, {
    [LIST]: [200, { files: [file("b".repeat(64))] }],
    "GET /v1/projects/p-legal/commits": [
      200,
      { commits: [{ id: "c-8", seq: 8 }], next_before: null },
    ],
  });
  expect((await api.save(PATH, "a".repeat(64), "<p>new</p>")).ok).toBe(true);
  expect(await version()).toBe("b".repeat(64));
  expect(api.frameUrl?.(PATH)).toContain("/v1/projects/p-legal/commits/8/frame");
});
