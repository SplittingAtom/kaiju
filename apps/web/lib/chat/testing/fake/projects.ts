/** Projects, their files and commits (KOBE-163/585/586/592) (KOBE-717 area). */
import type { ProjectCommit, ProjectFile } from "@kaiju/protocol";
import type { FakeCore } from "./core";
import { filesHash } from "./direct-saves";
import { error, json, NOW, uuid, type FakeAnswer, type FakeRequest, type Json } from "./state";

export function projectCommits(
  k: FakeCore,
  method: string,
  id: string,
  rest: string[],
  body: Json | undefined,
): Response {
  if (!k.projects.some((p) => p.id === id)) return error(404, "not_found");
  const head = k.projectHeads.get(id) ?? { seq: 0, files: new Map<string, string>() };
  if (method === "GET" && rest.length === 0) {
    const commit: ProjectCommit = {
      id: uuid(11, head.seq),
      project_id: id,
      seq: head.seq,
      parent_id: head.seq > 1 ? uuid(11, head.seq - 1) : null,
      author_user_id: uuid(3, 1),
      author_kind: "user",
      thread_id: null,
      run_id: null,
      message: "Update",
      file_count: head.files.size,
      bytes: 1,
      created_at: NOW,
    };
    const commits = head.seq === 0 ? [] : [commit];
    return json(200, { commits, next_before: null });
  }
  if (method === "GET" && rest[1] === "files") {
    const path = rest.slice(2).map(decodeURIComponent).join("/");
    const text = Number(rest[0]) === head.seq ? head.files.get(path) : undefined;
    if (text === undefined) return error(404, "not_found");
    return new Response(new TextEncoder().encode(text), { status: 200 });
  }
  if (method === "POST" && rest[0] === "from-proposal") {
    k.fromProposalRequests.push(body ?? {});
    const next = k.nextFromProposal;
    k.nextFromProposal = undefined;
    if (next) return json(next.status, next.body);
    return json(200, {
      status: "committed",
      seq: head.seq + 1,
      commit_id: uuid(11, head.seq + 1),
    });
  }
  return error(404, "not_found");
}

export function projectFiles(
  k: FakeCore,
  method: string,
  id: string,
  sub: string | undefined,
  body: Json | undefined,
) {
  if (!k.projects.some((p) => p.id === id)) return error(404, "not_found");
  const held = k.projectFiles.get(id) ?? [];
  const file = (path: string): ProjectFile => ({
    id: uuid(11, held.indexOf(path) + 1),
    project_id: id,
    path,
    size_bytes: 1,
    sha256: "a".repeat(64),
    mime_type: "text/plain",
    source: "upload",
    added_by: uuid(3, 1),
    added_at: NOW,
  });
  if (method === "GET" && sub === undefined) return json(200, { files: held.map(file) });
  if (method === "POST" && sub === "import") {
    const folder = typeof body?.folder === "string" ? body.folder : "";
    const path = folder === "" ? String(body?.name) : `${folder}/${String(body?.name)}`;
    if (held.includes(path)) return error(409, "already_exists");
    k.projectFiles.set(id, [...held, path]);
    return json(201, file(path));
  }
  return error(404, "not_found");
}

/** KOBE-1205: a shared folder with the files below `from`, which leave there when they move. */
function newFolder(k: FakeCore, name: string, from: string, moves: boolean): Response {
  const { id, slug } = k.addSharedFolder(name);
  for (const [path, bytes] of [...k.workspaceFiles]) {
    if (!path.startsWith(from)) continue;
    k.workspaceFiles.set(`projects/${slug}/${path.slice(from.length)}`, bytes);
    if (moves) k.workspaceFiles.delete(path);
  }
  return json(201, { ...k.projects.find((p) => p.id === id), my_role: "owner" });
}

/** Answers its team-scoped paths; undefined for any other. */
export function projectsArea(k: FakeCore, req: FakeRequest): FakeAnswer {
  const { method, url } = req;
  const body = req.body;
  const parts = url.pathname.split("/").filter(Boolean); // v1, area, id, action, sub
  const [, area, id, action, sub] = parts;
  if (area === "projects" && id === undefined && method === "GET") {
    const folders = url.searchParams.get("kind") === "folder";
    return json(200, {
      projects: k.projects.filter((p) => (p["kind"] === "folder") === folders),
    });
  }
  if (area === "projects" && id && action === undefined && method === "GET") {
    const project = k.projects.find((p) => p.id === id);
    return project ? json(200, project) : error(404, "not_found");
  }
  if (area === "projects" && id === "from-folder" && method === "POST") {
    // Promote to project (KOBE-586): the folder's name makes the project; recorded in requests.
    const asked = body as { name?: unknown; kind?: unknown; path?: unknown } | undefined;
    const name = String(asked?.name ?? "");
    const root = `${String(asked?.path)}/`;
    const now = [...k.workspaceFiles.keys()].filter((p) => p.startsWith(root));
    const told = (body as { files_sha256?: string } | undefined)?.files_sha256;
    return (async () => {
      if (told !== (await filesHash(now))) {
        return error(409, "files_changed", "Files were added or removed since you looked.");
      }
      if (asked?.kind === "folder") return newFolder(k, name, `${String(asked.path)}/`, true);
      const projectId = k.addProject(name);
      return json(201, { ...k.projects.find((p) => p.id === projectId), my_role: "owner" });
    })();
  }
  if (area === "projects" && id && action === "folders") {
    return k.attached.route("project", method, id, sub);
  }
  if (area === "projects" && id === "from-folder" && action === "preview" && method === "GET") {
    const root = `${url.searchParams.get("path") ?? ""}/`;
    const files = [...k.workspaceFiles.keys()].filter((p) => p.startsWith(root));
    const hidden = files.map((p) => p.slice(root.length)).filter((p) => p.startsWith("."));
    return (async () =>
      json(200, {
        files: Math.max(files.length, 1),
        files_sha256: await filesHash(files),
        hidden: hidden.slice(0, 5),
        hidden_count: hidden.length,
      }))();
  }
  if (area === "projects" && id && action === "copy-to-folder" && method === "POST") {
    const source = k.projects.find((p) => p.id === id);
    const name = String((body as { name?: unknown } | undefined)?.name ?? "");
    return newFolder(k, name, `projects/${String(source?.["slug"])}/`, false);
  }
  if (area === "projects" && id && action === "files")
    return projectFiles(k, method, id, sub, body);
  if (area === "projects" && id && action === "commits") {
    return projectCommits(k, method, id, parts.slice(4), body);
  }
  return undefined;
}
