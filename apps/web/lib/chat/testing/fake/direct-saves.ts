/**
 * Saving directly (KOBE-1201/1203): uploads, `/save`, the files and the content at the latest
 * version of a project that saves directly. Its files are the workspace files below its
 * `projects/<slug>/`, as the member's own view of them is.
 */
import type {
  AddFromMyFilesRequest,
  ProjectFile,
  ProjectSaveChange,
  ProjectSaveConflictItem,
  ProjectSaveResponse,
  TakenName,
} from "@kaiju/protocol";
import { sha256Hex } from "../../../files/editor";
import type { FakeCore } from "./core";
import { error, json, NOW, uuid, type FakeAnswer, type FakeRequest } from "./state";

/** One fake project that saves directly. */
export interface FakeDirectProject {
  readonly slug: string;
  seq: number;
  /** Each `/save` that went through: one version. */
  readonly versions: (readonly ProjectSaveChange[])[];
  /** Each drop of My files that went through: one version. */
  readonly added: AddFromMyFilesRequest[];
  readonly uploads: Map<string, Uint8Array>;
  /** Renames others made: what a conflict on the old name says. */
  readonly movedTo: Map<string, string>;
  /** The next saves answer these instead, in order. */
  readonly refusals: Response[];
}

/** Names the files a preview told of (the server's hash of their paths). */
export const filesHash = (paths: readonly string[]): Promise<string> =>
  sha256Hex(new TextEncoder().encode(JSON.stringify([...paths].sort())));

const root = (d: FakeDirectProject) => `projects/${d.slug}/`;

function held(k: FakeCore, d: FakeDirectProject): Map<string, Uint8Array> {
  return new Map(
    [...k.workspaceFiles].flatMap(([path, bytes]) =>
      path.startsWith(root(d)) ? [[path.slice(root(d).length), bytes] as const] : [],
    ),
  );
}

async function conflicts(
  files: ReadonlyMap<string, Uint8Array>,
  d: FakeDirectProject,
  changes: readonly ProjectSaveChange[],
): Promise<ProjectSaveConflictItem[]> {
  const out: ProjectSaveConflictItem[] = [];
  const now = async (path: string, bytes: Uint8Array) => ({
    file_id: uuid(12, [...files.keys()].indexOf(path) + 1),
    sha256: await sha256Hex(bytes),
    size_bytes: bytes.length,
    mime_type: "text/plain",
    changed_by: uuid(3, 2),
    changed_at: NOW,
  });
  const free = async (path: string) => {
    const bytes = files.get(path);
    if (bytes) out.push({ path, reason: "name_taken", current: await now(path, bytes) });
    else if ([...files.keys()].some((f) => f.startsWith(`${path}/`))) {
      out.push({ path, reason: "path_clash", clash: path });
    }
  };
  for (const c of changes) {
    if (c.op === "new_folder") {
      if ([...files.keys()].some((f) => f === c.path || f.startsWith(`${c.path}/`))) {
        out.push({ path: c.path, reason: "name_taken" });
      }
      continue;
    }
    if (c.base_sha256 === null) {
      await free(c.path);
      continue;
    }
    const bytes = files.get(c.path);
    const to = d.movedTo.get(c.path);
    if (!bytes) out.push({ path: c.path, reason: "deleted", ...(to ? { moved_to: to } : {}) });
    else if ((await sha256Hex(bytes)) !== c.base_sha256) {
      out.push({ path: c.path, reason: "changed", current: await now(c.path, bytes) });
    } else if (c.op === "move") await free(c.to);
  }
  return out;
}

async function save(
  k: FakeCore,
  d: FakeDirectProject,
  changes: readonly ProjectSaveChange[],
): Promise<Response> {
  await k.saveGate;
  const refusal = d.refusals.shift();
  if (refusal) return refusal;
  const files = held(k, d);
  const inTheWay = await conflicts(files, d, changes);
  if (inTheWay.length > 0) {
    return json(409, {
      code: "save_conflict",
      message: "Someone else changed these files. Nothing was saved.",
      head_seq: d.seq,
      conflicts: inTheWay,
    });
  }
  const saved: { path: string; sha256: string; size_bytes: number }[] = [];
  const puts = new Map<ProjectSaveChange, Uint8Array>();
  for (const c of changes) {
    if (c.op !== "put") continue;
    const bytes = c.content.from === "upload" ? d.uploads.get(c.content.upload_id) : undefined;
    if (!bytes) return error(409, "upload_missing", "The upload is gone. Upload it again.");
    puts.set(c, bytes);
    saved.push({ path: c.path, sha256: await sha256Hex(bytes), size_bytes: bytes.length });
  }
  // Nothing is awaited from here on: the files and the version change at once, as on the server.
  for (const c of changes) {
    const put = puts.get(c);
    if (put !== undefined) k.workspaceFiles.set(root(d) + c.path, put);
    else if (c.op === "put") continue;
    else if (c.op === "new_folder") {
      k.workspaceFiles.set(`${root(d)}${c.path}/.keep`, new Uint8Array());
      k.workspaceDirs.add(root(d) + c.path);
    } else {
      const bytes = files.get(c.path) ?? new Uint8Array();
      k.workspaceFiles.delete(root(d) + c.path);
      if (c.op === "move") k.workspaceFiles.set(root(d) + c.to, bytes);
    }
  }
  d.versions.push(changes);
  d.seq += 1;
  const answer: ProjectSaveResponse = {
    status: "saved",
    seq: d.seq,
    commit_id: uuid(11, d.seq),
    files: saved,
  };
  return json(200, answer);
}

async function files(k: FakeCore, id: string, d: FakeDirectProject): Promise<Response> {
  const list = await Promise.all(
    [...held(k, d)].map(async ([path, bytes], i): Promise<ProjectFile> => ({
      id: uuid(12, i + 1),
      project_id: id,
      path,
      size_bytes: bytes.length,
      sha256: await sha256Hex(bytes),
      mime_type: "text/plain",
      source: "upload",
      added_by: uuid(3, 1),
      added_at: NOW,
    })),
  );
  return json(200, { files: list });
}

/**
 * Files of My files added as one version (KOBE-1206), or 409 with the taken names; `preview` only
 * tells. Names are compared as they are: capitals and accents are the server's own tests.
 */
async function addFromMyFiles(
  k: FakeCore,
  d: FakeDirectProject,
  asked: AddFromMyFilesRequest,
  preview: boolean,
): Promise<Response> {
  if (!preview) await k.saveGate;
  const refusal = d.refusals.shift();
  if (refusal) return refusal;
  const now = held(k, d);
  const at = (name: string) => (asked.folder === undefined ? name : `${asked.folder}/${name}`);
  const sources = asked.paths.flatMap((path) =>
    [...k.workspaceFiles.keys()]
      .filter((f) => f === path || f.startsWith(`${path}/`))
      .map((source) => ({ source, path: at(source.slice(path.lastIndexOf("/") + 1)) })),
  );
  if (sources.length === 0) return error(404, "source_missing", "It is not in My files.");
  const files = await filesHash(sources.map((s) => s.source));
  if (!preview && asked.files_sha256 !== files) {
    return error(409, "files_changed", "Files were added or removed since you looked.");
  }
  const taken: TakenName[] = [];
  const placed: { source: string; path: string }[] = [];
  for (const { source, path } of sources) {
    const choice = (asked.choices ?? []).find((c) => c.source === source);
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const to = choice !== undefined && "name" in choice ? folder + choice.name : path;
    const there = now.get(to);
    const sha256 = there && (await sha256Hex(there));
    const same = sha256 === (await sha256Hex(k.workspaceFiles.get(source) ?? new Uint8Array()));
    const agreed =
      choice !== undefined && "overwrite_sha256" in choice && choice.overwrite_sha256 === sha256;
    if (sha256 === undefined || same || agreed) {
      placed.push({ source, path: to });
      continue;
    }
    let n = 2;
    const name = to.slice(folder.length);
    const numbered = () => name.replace(/(\.[^.]*)?$/, (ext) => `-${n}${ext}`);
    while (now.has(folder + numbered())) n += 1;
    taken.push({ source, path: to, suggestion: numbered(), current_sha256: sha256 });
  }
  if (preview) {
    const hidden = sources.map((s) => s.path).filter((p) => /(^|\/)\./.test(p));
    return json(200, {
      files: sources.length,
      files_sha256: files,
      hidden,
      hidden_count: hidden.length,
      taken,
      may_move: !k.legalHold,
    });
  }
  if (taken.length > 0) {
    return json(409, { code: "names_taken", message: "Names are taken already.", taken });
  }
  if (asked.mode === "move" && k.legalHold) {
    return error(409, "legal_hold", "Your files are under a legal hold.");
  }
  for (const { source, path } of placed) {
    k.workspaceFiles.set(root(d) + path, k.workspaceFiles.get(source) ?? new Uint8Array());
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      k.workspaceDirs.add(root(d) + path.slice(0, at));
    }
    if (asked.mode === "move") k.workspaceFiles.delete(source);
  }
  d.added.push(asked);
  d.seq += 1;
  return json(200, { status: "saved", seq: d.seq, commit_id: uuid(11, d.seq), added: placed });
}

/** Answers for the projects made with `addDirectProject`; undefined for any other path. */
export function directSavesArea(k: FakeCore, req: FakeRequest): FakeAnswer {
  const [, area, id = "", action, ...rest] = req.url.pathname.split("/").filter(Boolean);
  const d = area === "projects" ? k.directProjects.get(id) : undefined;
  if (!d) return undefined;
  if (action === "files" && rest.length === 0 && req.method === "GET") return files(k, id, d);
  if (action === "uploads" && req.method === "POST") {
    const raw = req.raw;
    return (async () => {
      const bytes =
        raw instanceof Blob
          ? new Uint8Array(await raw.arrayBuffer())
          : new Uint8Array(raw as Uint8Array<ArrayBuffer>);
      const uploadId = uuid(13, d.uploads.size + 1);
      d.uploads.set(uploadId, bytes);
      return json(201, {
        upload_id: uploadId,
        sha256: await sha256Hex(bytes),
        size_bytes: bytes.length,
      });
    })();
  }
  if (action === "add-from-my-files" && req.method === "POST") {
    const asked = req.body as unknown as AddFromMyFilesRequest;
    return addFromMyFiles(k, d, asked, rest[0] === "preview");
  }
  if (action === "save" && req.method === "POST") {
    return save(k, d, (req.body as unknown as { changes: ProjectSaveChange[] }).changes);
  }
  if (action === "commits" && rest.length === 0 && req.method === "GET") {
    const newest = {
      id: uuid(11, d.seq),
      seq: d.seq,
      message: "Saved",
      author_user_id: uuid(3, 1),
      author_kind: "user",
      file_count: 1,
      bytes: 1,
      created_at: NOW,
    };
    return json(200, { commits: [newest], next_before: null });
  }
  if (action === "commits" && rest[1] === "files" && req.method === "GET") {
    const bytes = held(k, d).get(rest.slice(2).map(decodeURIComponent).join("/"));
    return bytes === undefined || Number(rest[0]) !== d.seq
      ? error(404, "not_found")
      : new Response(new Uint8Array(bytes), { status: 200 });
  }
  return undefined;
}
