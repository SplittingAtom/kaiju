/** The caller's workspace files (KOBE-194/223/462/491/496/599) (KOBE-717 area). */
import { sha256Hex } from "../../../files/editor";
import type { FakeCore } from "./core";
import type { FakeFileVersion } from "./store";
import { error, json, NOW, type FakeAnswer, type FakeRequest } from "./state";

/** One folder's files (the root's too), each with its synced version (KOBE-462/491). */
export async function listWorkspace(k: FakeCore, dir: string): Promise<Response> {
  const inDir = (path: string) =>
    dir === ""
      ? !path.includes("/")
      : path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes("/");
  const files = [...k.workspaceFiles].filter(([path]) => inDir(path));
  const entries = await Promise.all(
    files.map(async ([path, bytes]) => ({
      name: path.split("/").at(-1),
      path,
      type: "file",
      size_bytes: bytes.length,
      mtime: NOW,
      source: "synced",
      owner: "server",
      area: "uploads",
      sha256: await sha256Hex(bytes),
    })),
  );
  const dirs = [...k.workspaceDirs].filter(inDir).map((path) => ({
    name: path.split("/").at(-1),
    path,
    type: "dir",
    size_bytes: null,
    mtime: NOW,
    source: "synced",
    owner: "sandbox",
    area: "workspace",
  }));
  return json(200, { path: dir, entries: [...dirs, ...entries] });
}

/** The editor's save (FE4): replaces the file when it still has `base_sha256`, else 409. */
export async function saveWorkspaceFile(k: FakeCore, url: URL, raw: unknown): Promise<Response> {
  await k.saveGate;
  const path = url.searchParams.get("path") ?? "";
  // No base: the save creates a new file (KOBE-591); it conflicts with a live file.
  const base = url.searchParams.get("base_sha256") ?? "";
  const current = k.workspaceFiles.get(path);
  const currentSha = current === undefined ? undefined : await sha256Hex(current);
  if (base === "" ? current !== undefined : currentSha !== base) {
    return json(409, {
      code: "version_conflict",
      message: "The file changed since you opened it.",
      current:
        current === undefined
          ? null
          : { sha256: currentSha, size_bytes: current.length, mtime: "2026-10-21T00:00:00.000Z" },
    });
  }
  const bytes = raw instanceof Uint8Array ? raw : new TextEncoder().encode(String(raw ?? ""));
  const proposal = url.searchParams.get("proposal");
  await recordVersions(k, path, current, new Uint8Array(bytes), {
    origin: proposal === null ? "member_save" : "proposal_commit",
    thread: url.searchParams.get("thread"),
  });
  k.workspaceFiles.set(path, new Uint8Array(bytes));
  k.workspaceSaves.push({ path, base, text: new TextDecoder().decode(bytes) });
  return json(200, {
    name: path.slice(path.lastIndexOf("/") + 1),
    path,
    type: "file",
    size_bytes: bytes.length,
    mtime: "2026-10-21T00:00:00.000Z",
    source: "synced",
    owner: "server",
    area: "workspace",
    sha256: await sha256Hex(bytes),
  });
}

/** KOBE-877: as the server, `before_review` when the replaced content is not the newest version. */
async function recordVersions(
  k: FakeCore,
  path: string,
  before: Uint8Array | undefined,
  after: Uint8Array,
  how: { readonly origin: FakeFileVersion["origin"]; readonly thread?: string | null },
): Promise<void> {
  const list = [...(k.fileVersions.get(path) ?? [])];
  const add = async (bytes: Uint8Array, origin: FakeFileVersion["origin"], committed: boolean) => {
    const version = list.length + 1;
    list.push({
      id: `00000000-0000-4000-8000-${String(version).padStart(12, "0")}`,
      version,
      origin,
      created_at: NOW,
      sha256: await sha256Hex(bytes),
      size_bytes: bytes.length,
      summary: committed ? "The agent's proposal" : null,
      thread_id: committed ? (how.thread ?? null) : null,
      run_id: null,
      bytes,
    });
  };
  if (before !== undefined && list.at(-1)?.sha256 !== (await sha256Hex(before))) {
    await add(before, "before_review", false);
  }
  await add(after, how.origin, how.origin === "proposal_commit");
  k.fileVersions.set(path, list);
}

const VERSION_PATH = /^\/v1\/workspace\/file-versions\/([^/]+)(\/restore)?$/;

function findVersion(k: FakeCore, id: string): { path: string; v: FakeFileVersion } | undefined {
  for (const [path, list] of k.fileVersions) {
    const v = list.find((x) => x.id === id);
    if (v) return { path, v };
  }
  return undefined;
}

/** `GET /v1/workspace/file-versions`, one version's content, and Restore (KOBE-877). */
function fileVersionsArea(k: FakeCore, req: FakeRequest): FakeAnswer {
  const { method, url } = req;
  if (url.pathname === "/v1/workspace/file-versions" && method === "GET") {
    const path = url.searchParams.get("path") ?? "";
    const list = k.fileVersions.get(path) ?? [];
    const versions = [...list].reverse().map(({ bytes: _bytes, ...v }) => {
      const previous = list[v.version - 2];
      return { ...v, size_change: previous ? v.size_bytes - previous.size_bytes : null };
    });
    return json(200, { path, versions });
  }
  const m = VERSION_PATH.exec(url.pathname);
  if (!m) return undefined;
  const found = findVersion(k, decodeURIComponent(m[1] ?? ""));
  if (!found) return error(404, "not_found");
  if (m[2] === undefined && method === "GET") {
    return new Response(new Uint8Array(found.v.bytes), {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
  }
  if (m[2] !== undefined && method === "POST") {
    return (async () => {
      const body = (req.body ?? {}) as { base_sha256?: string };
      const current = k.workspaceFiles.get(found.path);
      const currentSha = current === undefined ? undefined : await sha256Hex(current);
      if (currentSha !== body.base_sha256) {
        return json(409, { code: "version_conflict", message: "The file changed.", current: null });
      }
      await recordVersions(k, found.path, current, found.v.bytes, { origin: "restore" });
      k.workspaceFiles.set(found.path, found.v.bytes);
      return json(200, {
        name: found.path.slice(found.path.lastIndexOf("/") + 1),
        path: found.path,
        type: "file",
        size_bytes: found.v.bytes.length,
        mtime: "2026-10-21T00:00:00.000Z",
        source: "synced",
        owner: "server",
        area: "workspace",
        sha256: found.v.sha256,
      });
    })();
  }
  return undefined;
}

/** Answers its paths; undefined for any other. */
export function workspaceArea(k: FakeCore, req: FakeRequest): FakeAnswer {
  const { method, url } = req;
  const versions = fileVersionsArea(k, req);
  if (versions !== undefined) return versions;
  if (url.pathname === "/v1/workspace/proposal-base" && method === "GET") {
    const base = k.proposalBases.get(url.searchParams.get("proposal") ?? "");
    if (base === undefined) return error(404, "not_found");
    return new Response(new TextEncoder().encode(base), {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
  }
  if (url.pathname === "/v1/workspace/files/search" && method === "GET") {
    // KOBE-223: path contains q (case-insensitive), names starting with it first.
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const name = (path: string) => path.split("/").at(-1) ?? "";
    const entries = [...k.workspaceFiles]
      .filter(([path]) => path.toLowerCase().includes(q))
      .sort(
        ([a], [b]) =>
          Number(name(b).toLowerCase().startsWith(q)) - Number(name(a).toLowerCase().startsWith(q)),
      )
      .slice(0, limit)
      .map(([path, bytes]) => ({
        name: name(path),
        path,
        type: "file",
        size_bytes: bytes.length,
        mtime: NOW,
        source: "synced",
        owner: path.startsWith("uploads/") || path.startsWith("projects/") ? "server" : "sandbox",
        area: path.startsWith("uploads/")
          ? "uploads"
          : path.startsWith("projects/")
            ? "projects"
            : "workspace",
      }));
    return json(200, { entries });
  }
  if (url.pathname === "/v1/workspace/file-threads" && method === "GET") {
    return k.fileLinks.route(url) ?? error(404, "not_found");
  }
  if (url.pathname === "/v1/workspace/sync" && method === "POST") {
    return k.workspaceEvents.sync().then((synced) => json(200, synced));
  }
  if (url.pathname === "/v1/workspace/files" && method === "GET") {
    const dir = url.searchParams.get("path") ?? "";
    k.workspaceListings.push(dir);
    return listWorkspace(k, dir);
  }
  if (url.pathname === "/v1/workspace/files" && method === "DELETE") {
    const path = url.searchParams.get("path") ?? "";
    k.workspaceDeletes.push(path);
    if (!k.workspaceFiles.delete(path)) return error(404, "not_found");
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/v1/workspace/file" && method === "PUT") {
    return saveWorkspaceFile(k, url, req.raw);
  }
  if (url.pathname === "/v1/workspace/file" && method === "GET") {
    const bytes = k.workspaceFiles.get(url.searchParams.get("path") ?? "");
    if (!bytes) return error(404, "not_found");
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
  }
  return undefined;
}
