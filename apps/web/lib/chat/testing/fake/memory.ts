/** Memory documents (KOBE-155): the Undo chip's delete and restore (KOBE-717 area). */
import type { FakeCore } from "./core";
import { error, json, NOW, type FakeAnswer, type FakeRequest } from "./state";

/**
 * `/v1/memory/:id` (KOBE-155) for the Undo chip: DELETE answers 204, `POST .../restore` the doc
 * at the asked version. Both are recorded in `requests`; `failNext` makes one fail.
 */

export function memoryRoute(k: FakeCore, method: string, url: URL, headers: Headers): Response {
  if (headers.get("x-kaiju-team") !== k.teamId) return error(409, "team_mismatch");
  const [, , id, leaf] = url.pathname.split("/").filter(Boolean); // v1 memory id restore
  if (method === "DELETE" && id && leaf === undefined) {
    const at = k.memoryNotes.findIndex((n) => n.id === id);
    if (at >= 0) k.memoryNotes.splice(at, 1); // KOBE-1054: a deleted note is gone from the list
    return new Response(null, { status: 204 });
  }
  if (method === "POST" && id && leaf === "restore") {
    return json(200, {
      id,
      scope: "user",
      path: "notes.md",
      current_version: 3,
      size_bytes: 1,
      updated_at: NOW,
      updated_by: null,
      project_id: null,
      can_edit: true,
      content: "",
      versions: [],
    });
  }
  return error(404, "not_found");
}

const noteBody = (n: FakeCore["memoryNotes"][number]) => ({
  id: n.id,
  scope: n.scope,
  path: n.path,
  current_version: n.version ?? 1,
  size_bytes: n.content.length,
  updated_at: NOW,
  updated_by: null,
});

/** `GET /v1/memory?scope=` and `GET /v1/memory/:id` (KOBE-1053: the Files panel's Memory). */
function memoryRead(k: FakeCore, url: URL, headers: Headers): Response | undefined {
  if (headers.get("x-kaiju-team") !== k.teamId) return error(409, "team_mismatch");
  if (url.pathname === "/v1/memory") {
    const scope = url.searchParams.get("scope");
    if (scope !== "user" && scope !== "project") return error(400, "invalid_request");
    if (k.memoryOff.has(scope)) return error(403, "memory_disabled");
    const project = url.searchParams.get("project_id") ?? undefined;
    const docs = k.memoryNotes.filter(
      (n) => n.scope === scope && (scope === "user" || n.projectId === project),
    );
    return json(200, { docs: docs.map(noteBody) });
  }
  if (url.pathname === "/v1/memory/search") return memorySearch(k, url);
  const [, , id, leaf] = url.pathname.split("/").filter(Boolean);
  const note = leaf === undefined ? k.memoryNotes.find((n) => n.id === id) : undefined;
  if (!note) return undefined;
  if (k.memoryOff.has(note.scope)) return error(403, "memory_disabled");
  return json(200, noteDetail(note));
}

/**
 * `GET /v1/memory/search?q=&limit=` (KOBE-1059: the command palette): notes whose path contains
 * `q`, scopes in `memoryOff` left out (both off: 403 `memory_disabled`), project notes titled with
 * the project's name.
 */
function memorySearch(k: FakeCore, url: URL): Response {
  const q = (url.searchParams.get("q") ?? "").toLowerCase();
  if (q === "" || q.length > 100) return error(400, "invalid_request");
  if (k.memoryOff.has("user") && k.memoryOff.has("project")) return error(403, "memory_disabled");
  const limit = Number(url.searchParams.get("limit") ?? 20);
  const nameOf = (id: string | undefined) =>
    k.projects.find((p) => p["id"] === id)?.["name"] ?? null;
  const notes = k.memoryNotes
    .filter((n) => !k.memoryOff.has(n.scope) && n.path.toLowerCase().includes(q))
    .slice(0, limit)
    .map((n) => ({
      id: n.id,
      scope: n.scope,
      path: n.path,
      title: n.scope === "project" ? nameOf(n.projectId) : null,
    }));
  return json(200, { notes });
}

const noteDetail = (n: FakeCore["memoryNotes"][number]) => ({
  ...noteBody(n),
  project_id: n.projectId ?? null,
  can_edit: n.canEdit ?? true,
  content: n.content,
  versions: Array.from({ length: n.version ?? 1 }, (_, i) => ({
    version: (n.version ?? 1) - i,
    size_bytes: n.content.length,
    created_at: NOW,
    source: "panel",
  })),
});

/**
 * `PUT /v1/memory` (KOBE-1055: the note editor's save): replaces a known note's content at
 * `expected_version` (409 `version_conflict` when it moved on, 403 `read_only` without edit).
 */
function memoryWrite(k: FakeCore, url: URL, req: FakeRequest): Response {
  if (req.headers.get("x-kaiju-team") !== k.teamId) return error(409, "team_mismatch");
  const body = (req.body ?? {}) as {
    scope?: string;
    path?: string;
    content?: string;
    expected_version?: number;
  };
  const project = url.searchParams.get("project_id") ?? undefined;
  const at = k.memoryNotes.findIndex(
    (n) => n.scope === body.scope && n.path === body.path && n.projectId === project,
  );
  const note = k.memoryNotes[at];
  if (!note || typeof body.content !== "string") return error(404, "memory_not_found");
  if (note.canEdit === false) return error(403, "read_only");
  const version = note.version ?? 1;
  if (body.expected_version !== undefined && body.expected_version !== version)
    return error(409, "version_conflict");
  const next = { ...note, content: body.content, version: version + 1 };
  k.memoryNotes.splice(at, 1, next);
  return json(200, noteDetail(next));
}

/** Answers its paths; undefined for any other. */
export function memoryArea(k: FakeCore, req: FakeRequest): FakeAnswer {
  const { method, url, headers } = req;
  if (
    method === "GET" &&
    (url.pathname === "/v1/memory" || url.pathname.startsWith("/v1/memory/"))
  ) {
    const read = memoryRead(k, url, headers);
    if (read !== undefined) return read;
  }
  if (method === "PUT" && url.pathname === "/v1/memory") return memoryWrite(k, url, req);
  if (url.pathname.startsWith("/v1/memory/")) return memoryRoute(k, method, url, headers);
  return undefined;
}
