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
  const [, , id, leaf] = url.pathname.split("/").filter(Boolean);
  const note = leaf === undefined ? k.memoryNotes.find((n) => n.id === id) : undefined;
  if (!note) return undefined;
  if (k.memoryOff.has(note.scope)) return error(403, "memory_disabled");
  return json(200, { ...noteBody(note), content: note.content, versions: [] });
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
  if (url.pathname.startsWith("/v1/memory/")) return memoryRoute(k, method, url, headers);
  return undefined;
}
