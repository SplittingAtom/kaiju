import { isUnderLegalHold, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  ADD_FILES_MAX,
  isMemberDropPath,
  type AddChoice,
  type AddFromMyFilesPreview,
  type AddFromMyFilesRequest,
  type AddFromMyFilesTarget,
  type ProjectSaveChange,
  type TakenName,
} from "@kaiju/protocol";
import {
  ancestorsOf,
  areaOf,
  baseName,
  isInternalPath,
  joinPath,
  numberedPath,
} from "../workspace-files/paths.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { currentEntries, listLive } from "../workspace-sync/store.js";
import { currentTree } from "./file-versions.js";
import { isConflictCopy } from "./paths.js";
import { filesHash, hiddenNames } from "./promote.js";
import {
  defaultMessage,
  previewSave,
  saveDirectly,
  type SaveDeps,
  type SaveResult,
} from "./save.js";

/**
 * Files and folders of My files into a shared folder, or a project that saves directly (KOBE-1206,
 * Shared Folders UI7). This decides which file goes where and which names are taken; the version,
 * the limits and, for a move, the removal of the originals are one {@link saveDirectly}, in one
 * transaction. Each file is named there with the content read here, so whatever changes in between,
 * on either side, sends it back to be read again.
 */

export type AddRefusal =
  /** No such file or folder in My files. */
  | "not_found"
  | "outside_my_files"
  | "too_many_at_once"
  | "folder_gone"
  /** A folder of the drop has the name of a file there. */
  | "path_clash"
  | "conflict_source"
  /** Not the files the member was told of. */
  | "files_changed";

export type AddResult =
  | {
      readonly status: "added";
      readonly saved: Extract<SaveResult, { status: "saved" | "unchanged" }>;
      readonly added: readonly { readonly source: string; readonly path: string }[];
    }
  | { readonly status: "taken"; readonly taken: readonly TakenName[] }
  | { readonly status: "not_added"; readonly error: AddRefusal; readonly path?: string }
  | Extract<SaveResult, { status: "refused" }>;

type NotAdded = Extract<AddResult, { status: "not_added" }>;
type Refused = Extract<AddResult, { status: "not_added" | "refused" }>;

const notAdded = (error: AddRefusal, path?: string): NotAdded => ({
  status: "not_added",
  error,
  ...(path === undefined ? {} : { path }),
});

interface Source {
  /** In My files. */
  readonly source: string;
  /** Below the folder it is dropped on: `plan.md`, `docs/a.md`. */
  readonly rel: string;
  readonly sha256: string;
}

/** The files the drop names, folders with everything in them, each once. */
async function sourcesIn(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  paths: readonly string[],
): Promise<Source[] | NotAdded> {
  const found = new Map<string, Source>();
  for (const path of paths) {
    if (isInternalPath(path)) return notAdded("not_found", path);
    // A file the member dropped on My files is theirs, though it lies in uploads/ (KOBE-199).
    if (areaOf(path) !== "workspace" && !isMemberDropPath(path)) {
      return notAdded("outside_my_files", path);
    }
    const [exact] = await currentEntries(tx, owner, [path]);
    const live =
      exact && !exact.deleted
        ? [exact]
        : isMemberDropPath(path)
          ? []
          : await listLive(tx, owner, `${path}/`, ADD_FILES_MAX + 1);
    if (live.length === 0) return notAdded("not_found", path);
    const above = path.length - baseName(path).length;
    for (const e of live) {
      if (isInternalPath(e.path) || e.sha256 === undefined) return notAdded("not_found", e.path);
      if (isConflictCopy(e.path)) return notAdded("conflict_source", e.path);
      if (!found.has(e.path)) {
        found.set(e.path, { source: e.path, rel: e.path.slice(above), sha256: e.sha256 });
      }
    }
    if (found.size > ADD_FILES_MAX) return notAdded("too_many_at_once");
  }
  return [...found.values()];
}

const folderOf = (path: string) => ancestorsOf(path).at(-1) ?? "";

/** Names that look the same: capitals aside, and however an accent is encoded. */
const folded = (path: string) => path.normalize("NFC").toLowerCase();

interface Placed {
  readonly source: string;
  readonly path: string;
  readonly change: Extract<ProjectSaveChange, { op: "put" }>;
  /** It is there already, with this content. */
  readonly same: boolean;
}

/**
 * Where each file goes, and the names that are taken and not settled by a choice. `now`: the files
 * there, path to content.
 */
export function placeFiles(
  now: ReadonlyMap<string, string>,
  sources: readonly Source[],
  folder: string,
  choices: readonly AddChoice[],
): { readonly placed: readonly Placed[]; readonly taken: readonly TakenName[] } | Refused {
  const folders = new Set([...now.keys()].flatMap(ancestorsOf));
  if (folder !== "" && !folders.has(folder)) return notAdded("folder_gone", folder);
  const likeFolder = new Map([...folders].map((f) => [folded(f), f]));
  const likeFile = new Map([...now.keys()].map((f) => [folded(f), f]));
  const choiceOf = new Map(choices.map((c) => [c.source, c]));

  /** The folder a file goes to, as it is written there when there is one that looks the same. */
  const folderFor = (rel: string) =>
    rel
      .split("/")
      .slice(0, -1)
      .reduce((at, name) => {
        const next = joinPath(at, name);
        if (folders.has(next)) return next;
        // Also one that an earlier file of the drop makes.
        const like = likeFolder.get(folded(next)) ?? next;
        likeFolder.set(folded(next), like);
        return like;
      }, folder);
  const wanted = sources.map((s) => joinPath(folderFor(s.rel), baseName(s.rel)));
  /** The file there that has this name, or one that looks the same. */
  const thereAt = (path: string) => (now.has(path) ? path : likeFile.get(folded(path)));

  const used = new Set<string>();
  /** A file there can be overwritten once; a new one needs a name that looks like no other. */
  const isFree = (path: string) =>
    !used.has(path) &&
    !likeFolder.has(folded(path)) &&
    (now.has(path) || !usedLike.has(folded(path)));
  const usedLike = new Set<string>();
  const placed: Placed[] = [];
  const open: { source: string; path: string; current?: string }[] = [];
  for (const [i, s] of sources.entries()) {
    const natural = wanted[i] as string;
    const above = ancestorsOf(natural)
      .filter((f) => !folders.has(f))
      .map(thereAt)
      .find((f) => f !== undefined);
    if (above !== undefined) return notAdded("path_clash", above);
    const choice = choiceOf.get(s.source);
    const named = choice !== undefined && "name" in choice;
    const wish = named ? joinPath(folderOf(natural), choice.name) : natural;
    const path = thereAt(wish) ?? wish;
    if (isInternalPath(path)) return { status: "refused", error: "invalid_path", path };
    const current = now.get(path);
    const free = isFree(path);
    const overwrite =
      choice !== undefined && "overwrite_sha256" in choice && choice.overwrite_sha256 === current;
    if (!free || (current !== undefined && current !== s.sha256 && !overwrite)) {
      open.push({ source: s.source, path, ...(free && current ? { current } : {}) });
      continue;
    }
    used.add(path);
    usedLike.add(folded(path));
    placed.push({
      source: s.source,
      path,
      same: current === s.sha256,
      change: {
        op: "put",
        path,
        base_sha256: current ?? null,
        content: { from: "workspace_file", path: s.source, sha256: s.sha256 },
      },
    });
  }
  // Names nobody has: not there, not in the drop, not suggested for another file.
  const busy = new Set([
    ...[...now.keys(), ...wanted].map(folded),
    ...likeFolder.keys(),
    ...usedLike,
  ]);
  /** The last number tried for a name, so that many files of one name are not counted from 2 each. */
  const tried = new Map<string, number>();
  const taken = open.map(({ source, path, current }): TakenName => {
    let n = (tried.get(folded(path)) ?? 1) + 1;
    while (busy.has(folded(numberedPath(path, n)))) n += 1;
    tried.set(folded(path), n);
    const free = numberedPath(path, n);
    busy.add(folded(free));
    return {
      source,
      path,
      suggestion: baseName(free),
      ...(current === undefined ? {} : { current_sha256: current }),
    };
  });
  return { placed, taken };
}

/** The drop against My files and the folder as they are now. */
const place = (
  db: KaijuDb,
  owner: WorkspaceOwner,
  projectId: string,
  request: AddFromMyFilesTarget & Partial<Pick<AddFromMyFilesRequest, "choices" | "files_sha256">>,
) =>
  withTeam(db, owner.teamId, async (tx) => {
    const sources = await sourcesIn(tx, owner, request.paths);
    if (!Array.isArray(sources)) return sources;
    // Every file is named to the save, so nothing that comes later goes along either.
    const files = filesHash(sources.map((s) => s.source));
    if (request.files_sha256 !== undefined && request.files_sha256 !== files) {
      return notAdded("files_changed");
    }
    const tree = await currentTree(tx, owner.teamId, projectId);
    const now = new Map([...tree].map(([path, f]) => [path, f.sha256]));
    const result = placeFiles(now, sources, request.folder ?? "", request.choices ?? []);
    if ("status" in result) return result;
    const held = await isUnderLegalHold(tx, owner.teamId, owner.userId);
    return { ...result, sources, files, held };
  });

/** Overwrite where that is possible, else the new name: what adds the fewest files. */
const firstAnswer = (t: TakenName): ProjectSaveChange => ({
  op: "put",
  path: t.current_sha256 === undefined ? joinPath(folderOf(t.path), t.suggestion) : t.path,
  base_sha256: t.current_sha256 ?? null,
  content: { from: "workspace_file", path: t.source },
});

/** What the dialog says before anything is saved. The caller may edit the project. */
export async function previewAdd(
  deps: SaveDeps,
  owner: WorkspaceOwner,
  projectId: string,
  request: AddFromMyFilesTarget,
): Promise<AddFromMyFilesPreview | Refused> {
  const at = await place(deps.db, owner, projectId, request);
  if ("status" in at) return at;
  const { placed, taken, sources, files, held } = at;
  // What no answer in the dialog would change: too many files, too large, a path too long.
  const tried = await previewSave(deps, {
    owner,
    projectId,
    changes: [...placed.map((p) => p.change), ...taken.map(firstAnswer)],
  });
  if (tried.status === "refused" && !SOURCE_MOVED_ON.has(tried.error)) return tried;
  return {
    files: sources.length,
    files_sha256: files,
    ...hiddenNames(sources.map((s) => s.rel)),
    taken: [...taken],
    may_move: !held,
  };
}

/** Refusals of a save that only say My files changed since it was read. */
const SOURCE_MOVED_ON: ReadonlySet<string> = new Set(["source_missing", "source_changed"]);

const ROUNDS = 3;

/** Saves the drop as one version, and for a move takes the originals out of My files, or neither. */
export async function addFromMyFiles(
  deps: SaveDeps,
  owner: WorkspaceOwner,
  projectId: string,
  request: AddFromMyFilesRequest,
): Promise<AddResult> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const at = await place(deps.db, owner, projectId, request);
    if ("status" in at) return at;
    if (at.taken.length > 0) return { status: "taken", taken: at.taken };
    const { placed } = at;
    const fresh = placed.filter((p) => !p.same).map((p) => p.change);
    const saved = await saveDirectly(deps, {
      owner,
      projectId,
      changes: placed.map((p) => p.change),
      message: defaultMessage(fresh),
      source: "my_files",
      ...(request.mode === "move" ? { removeSources: true } : {}),
    });
    if (saved.status === "saved" || saved.status === "unchanged") {
      const added = placed.map(({ source, path }) => ({ source, path }));
      return { status: "added", saved, added };
    }
    if (saved.status === "refused") {
      if (SOURCE_MOVED_ON.has(saved.error)) continue;
      return saved;
    }
    // A folder and a file of one name in the same drop can't both be there.
    const clash = saved.conflicts.find((c) => c.reason === "path_clash");
    if (clash !== undefined && round === ROUNDS - 1) {
      return notAdded("path_clash", clash.clash ?? clash.path);
    }
  }
  return { status: "refused", error: "busy" };
}
