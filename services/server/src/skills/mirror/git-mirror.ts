import * as fs from "node:fs";
import git, { Errors, type HttpClient, type TreeEntry } from "isomorphic-git";
import { mirrorTagName, type PackageFiles } from "@kaiju/protocol";
import {
  CATALOG_JSON_PATH,
  readCatalogJson,
  type CatalogEntry,
  withoutVersions,
  writeCatalogJson,
} from "./catalog-json.js";

/**
 * The git side of the catalog mirror (KOBE-343, SK29), independent of the database. A session
 * reads the remote's refs once, fetches the branch's recent history, then appends one commit per
 * version on top of the remote's head and pushes it with an annotated tag `<name>/v<semver>`.
 *
 * Append-only by construction: every commit's parent is the remote head (fetched, or the commit
 * this session just pushed), pushes are never forced (isomorphic-git refuses a non-fast-forward
 * and an existing tag), and an existing tag is never moved: when the remote already has the tag
 * with exactly this version's tree it counts as pushed, otherwise it is a conflict for a person to
 * resolve. A commit already on the branch for this version (a crash between the branch and the
 * tag push) is tagged rather than committed twice.
 */

/** Commits read back for the "already committed" check. */
export const MIRROR_HISTORY_DEPTH = 100;

export interface MirrorAuthor {
  readonly name: string;
  readonly email: string;
}

export interface MirrorVersionInput {
  readonly registryVersionId: string;
  readonly name: string;
  readonly semver: string;
  readonly runtimeHash: string;
  readonly packageHash: string;
  /** Another tag than `<name>/v<semver>`, for a second skill that got a freed name (KOBE-1194). */
  readonly tag?: string;
  /** A newer version is there already: that one stays in `skills/<name>/` (KOBE-1194). */
  readonly behind?: boolean;
  /** The package files, `provenance.json` included, as they go under `skills/<name>/`. */
  readonly files: PackageFiles;
}

export interface MirroredVersion {
  readonly commit: string;
  readonly tag: string;
  readonly tree: string;
  /** The remote already had this tag with this tree; nothing was pushed. */
  readonly existing: boolean;
}

/** A problem with one version (the next one may still go); anything else stops the session. */
export class MirrorVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MirrorVersionError";
  }
}

export interface MirrorLabels {
  readonly about: string;
  readonly trailer: string;
}

const CATALOG_LABELS: MirrorLabels = {
  about:
    "An approved Kaiju catalog version, mirrored one way: Kaiju never reads this repository back.",
  trailer: "Kobe-Registry-Version",
};

export interface MirrorRemote {
  readonly url: string;
  readonly branch: string;
  readonly http: HttpClient;
  readonly author: MirrorAuthor;
  readonly now?: () => Date;
  /** What the commits say they hold, and the trailer naming a version; default: the Catalog's. */
  readonly labels?: MirrorLabels;
  /** `name@semver` versions to leave out of `catalog.json` (withdrawn, see mirror-store.ts). */
  readonly withdrawn?: ReadonlySet<string>;
}

interface RemoteRef {
  readonly oid: string;
  readonly peeled?: string;
}

const BLOB = "100644";
const GITATTRIBUTES = new TextEncoder().encode("* -text\n");
const TREE = "040000";

/** Git's tree order: byte order of names, a directory compared as `name/`. */
function gitOrder(a: TreeEntry, b: TreeEntry): number {
  const ka = Buffer.from(a.type === "tree" ? `${a.path}/` : a.path);
  const kb = Buffer.from(b.type === "tree" ? `${b.path}/` : b.path);
  return Buffer.compare(ka, kb);
}

export class MirrorSession {
  private head: string | null = null;
  private tags = new Map<string, RemoteRef>();

  private constructor(
    private readonly remote: MirrorRemote,
    private readonly dir: string,
  ) {}

  /** Inits the work repository in `dir` (empty, owned by the caller) and reads the remote. */
  static async open(remote: MirrorRemote, dir: string): Promise<MirrorSession> {
    const s = new MirrorSession(remote, dir);
    await git.init({ fs, dir, defaultBranch: remote.branch });
    await git.addRemote({ fs, dir, remote: "origin", url: remote.url });
    const info = await git.getRemoteInfo2({
      http: remote.http,
      url: remote.url,
      protocolVersion: 1,
    });
    const refs = (info.refs ?? []) as { ref: string; oid: string; peeled?: string }[];
    for (const r of refs) {
      if (r.ref.startsWith("refs/tags/"))
        s.tags.set(r.ref, { oid: r.oid, ...(r.peeled ? { peeled: r.peeled } : {}) });
    }
    const branch = refs.find((r) => r.ref === `refs/heads/${remote.branch}`);
    if (branch) {
      const fetched = await git.fetch({
        fs,
        http: remote.http,
        dir,
        remote: "origin",
        ref: remote.branch,
        singleBranch: true,
        depth: MIRROR_HISTORY_DEPTH,
        tags: false,
      });
      s.head = fetched.fetchHead ?? branch.oid;
      await s.setRef(`refs/heads/${remote.branch}`, s.head);
    }
    return s;
  }

  get headCommit(): string | null {
    return this.head;
  }

  /** Mirrors one version: its commit (new or found) and its tag, both on the remote. */
  async mirror(v: MirrorVersionInput): Promise<MirroredVersion> {
    const tagName = v.tag ?? mirrorTagName(v.name, v.semver);
    const tagRef = `refs/tags/${tagName}`;
    const tree = await this.writeFiles(v.files);
    const existingTag = this.tags.get(tagRef);
    if (existingTag) {
      const commit = existingTag.peeled ?? existingTag.oid;
      if ((await this.skillTreeAt(commit, v.name)) !== tree)
        throw new MirrorVersionError(
          `the remote already has tag ${tagName} with other content; Kaiju never moves a tag`,
        );
      // Listed again when it was left out (withdrawn, then published again: P2-10).
      await this.commitCatalog(this.catalogEntry(v, tagName), `${v.name} v${v.semver} listed`);
      return { commit, tag: tagName, tree, existing: true };
    }
    const newer = v.behind && this.head ? await this.skillTreeAt(this.head, v.name) : null;
    const commit = (await this.findCommitted(v, tree)) ?? (await this.commit(v, tree, tagName));
    await this.pushTag(v, tagName, commit);
    if (newer && newer !== tree) await this.restoreSkill(v.name, newer);
    return { commit, tag: tagName, tree, existing: false };
  }

  /** A commit that puts a newer version of a skill back after an older one got its tag. */
  private async restoreSkill(name: string, tree: string): Promise<void> {
    const base = (await git.readCommit({ fs, dir: this.dir, oid: this.head as string })).commit;
    const root = await this.setPath(base.tree, ["skills", name], {
      mode: TREE,
      path: name,
      type: "tree",
      oid: tree,
    });
    await this.commitTree(root, [`${name}: back to its newest version`, ""]);
  }

  /**
   * Rewrites `catalog.json` without the withdrawn versions (P2-10) as its own commit, when that
   * changes it; returns the commit, or null when nothing changed (or the branch doesn't exist).
   */
  async withdrawFromCatalog(): Promise<string | null> {
    return this.commitCatalog(null, "Withdraw versions from catalog.json");
  }

  /**
   * Makes `skills/<name>/` exactly this version's files (KOBE-1197): after an older version got its
   * tag, when a version was withdrawn, or when a skill came back whose tags were there already.
   */
  async place(v: MirrorVersionInput): Promise<void> {
    const tree = await this.writeFiles(v.files);
    if (!this.head || (await this.skillTreeAt(this.head, v.name)) === tree) return;
    await this.restoreSkill(v.name, tree);
  }

  /**
   * Takes skills out of the branch and `catalog.json` in one new commit (KOBE-1197); their older
   * commits and tags stay. Null: none of them was there.
   */
  async remove(names: readonly string[]): Promise<string | null> {
    if (!this.head) return null;
    const base = (await git.readCommit({ fs, dir: this.dir, oid: this.head })).commit.tree;
    const rootEntries = (await git.readTree({ fs, dir: this.dir, oid: base })).tree;
    const skills = rootEntries.find((e) => e.path === "skills" && e.type === "tree");
    const entries = skills ? (await git.readTree({ fs, dir: this.dir, oid: skills.oid })).tree : [];
    const gone = entries.filter((e) => names.includes(e.path)).map((e) => e.path);
    if (gone.length === 0) return null;
    const kept = entries.filter((e) => !gone.includes(e.path));
    const without = await this.setPath(base, ["skills"], {
      mode: TREE,
      path: "skills",
      type: "tree",
      oid: await git.writeTree({ fs, dir: this.dir, tree: kept }),
    });
    const index = readCatalogJson(await this.readCatalog(base));
    const root = await this.setPath(without, [CATALOG_JSON_PATH], {
      mode: BLOB,
      path: CATALOG_JSON_PATH,
      type: "blob",
      oid: await git.writeBlob({
        fs,
        dir: this.dir,
        blob: writeCatalogJson(
          Object.fromEntries(Object.entries(index).filter(([name]) => !gone.includes(name))),
          null,
        ),
      }),
    });
    return this.commitTree(root, [`Remove ${gone.join(", ")}`, ""]);
  }

  private catalogEntry(v: MirrorVersionInput, tagName: string): CatalogEntry {
    return {
      name: v.name,
      semver: v.semver,
      tag: tagName,
      runtimeHash: v.runtimeHash,
      packageHash: v.packageHash,
    };
  }

  /** The head's catalog without the withdrawn versions, plus `entry`. */
  private async nextCatalog(baseTree: string | null, entry: CatalogEntry | null) {
    const before = await this.readCatalog(baseTree);
    const kept = withoutVersions(readCatalogJson(before), this.remote.withdrawn ?? new Set());
    return { before, after: writeCatalogJson(kept, entry) };
  }

  /** A commit changing only `catalog.json` on the remote head, when that changes it. */
  private async commitCatalog(entry: CatalogEntry | null, title: string): Promise<string | null> {
    if (!this.head) return null;
    const baseTree = (await git.readCommit({ fs, dir: this.dir, oid: this.head })).commit.tree;
    const { before, after } = await this.nextCatalog(baseTree, entry);
    if (before ? Buffer.from(before).equals(Buffer.from(after)) : !entry) return null;
    const root = await this.setPath(baseTree, [CATALOG_JSON_PATH], {
      mode: BLOB,
      path: CATALOG_JSON_PATH,
      type: "blob",
      oid: await git.writeBlob({ fs, dir: this.dir, blob: after }),
    });
    return this.commitTree(root, [title, "", "Kaiju's catalog index, regenerated.", ""]);
  }

  /** Commits `root` on the head and pushes the branch (never forced). */
  private async commitTree(root: string, message: readonly string[]): Promise<string> {
    const sig = this.signature();
    const commit = await git.writeCommit({
      fs,
      dir: this.dir,
      commit: {
        message: message.join("\n"),
        tree: root,
        parent: this.head ? [this.head] : [],
        author: sig,
        committer: sig,
      },
    });
    const ref = `refs/heads/${this.remote.branch}`;
    await this.setRef(ref, commit);
    await this.push(ref);
    this.head = commit;
    return commit;
  }

  private async setRef(ref: string, value: string): Promise<void> {
    await git.writeRef({ fs, dir: this.dir, ref, value, force: true });
  }

  /** Writes the package as a tree (blobs 100644) and returns its oid. */
  private async writeFiles(files: PackageFiles): Promise<string> {
    const root = new Map<string, unknown>();
    for (const [path, bytes] of files) {
      const parts = path.split("/");
      let node = root;
      for (const dirName of parts.slice(0, -1)) {
        let next = node.get(dirName);
        if (!(next instanceof Map)) {
          next = new Map<string, unknown>();
          node.set(dirName, next);
        }
        node = next as Map<string, unknown>;
      }
      node.set(parts[parts.length - 1] as string, bytes);
    }
    const write = async (node: Map<string, unknown>): Promise<string> => {
      const entries: TreeEntry[] = [];
      for (const [name, child] of node) {
        if (child instanceof Map)
          entries.push({ mode: TREE, path: name, type: "tree", oid: await write(child) });
        else
          entries.push({
            mode: BLOB,
            path: name,
            type: "blob",
            oid: await git.writeBlob({ fs, dir: this.dir, blob: child as Uint8Array }),
          });
      }
      return git.writeTree({ fs, dir: this.dir, tree: entries.sort(gitOrder) });
    };
    return write(root);
  }

  /** The oid of `skills/<name>` in `commit`, or null when absent or unreadable. */
  private async skillTreeAt(commit: string, name: string): Promise<string | null> {
    try {
      const { oid } = await git.readTree({
        fs,
        dir: this.dir,
        oid: commit,
        filepath: `skills/${name}`,
      });
      return oid;
    } catch {
      return null;
    }
  }

  /** A commit on the fetched branch for this version with exactly this tree, if any. */
  private async findCommitted(v: MirrorVersionInput, tree: string): Promise<string | null> {
    if (!this.head) return null;
    const trailer = this.trailer(v);
    let log: Awaited<ReturnType<typeof git.log>>;
    try {
      log = await git.log({ fs, dir: this.dir, ref: this.head, depth: MIRROR_HISTORY_DEPTH });
    } catch (err) {
      // A shallow history ends in commits whose parents are missing.
      if (err instanceof Errors.NotFoundError) return null;
      throw err;
    }
    for (const entry of log) {
      if (!entry.commit.message.split("\n").includes(trailer)) continue;
      if ((await this.skillTreeAt(entry.oid, v.name)) === tree) return entry.oid;
    }
    return null;
  }

  private get labels(): MirrorLabels {
    return this.remote.labels ?? CATALOG_LABELS;
  }

  private trailer(v: MirrorVersionInput): string {
    return `${this.labels.trailer}: ${v.registryVersionId}`;
  }

  private signature() {
    const now = this.remote.now?.() ?? new Date();
    return {
      name: this.remote.author.name,
      email: this.remote.author.email,
      timestamp: Math.floor(now.getTime() / 1000),
      timezoneOffset: 0,
    };
  }

  /** Sets `entry` at `path` under `base` (a tree oid or none), writing every tree on the way. */
  private async setPath(base: string | null, path: string[], entry: TreeEntry): Promise<string> {
    const entries = base ? (await git.readTree({ fs, dir: this.dir, oid: base })).tree : [];
    const [first, ...rest] = path as [string, ...string[]];
    const existing = entries.find((e) => e.path === first);
    const replacement: TreeEntry =
      rest.length === 0
        ? { ...entry, path: first }
        : {
            mode: TREE,
            path: first,
            type: "tree",
            oid: await this.setPath(existing?.type === "tree" ? existing.oid : null, rest, entry),
          };
    const next = entries.filter((e) => e.path !== first).concat(replacement);
    return git.writeTree({ fs, dir: this.dir, tree: next.sort(gitOrder) });
  }

  private async readCatalog(rootTree: string | null): Promise<Uint8Array | null> {
    if (!rootTree) return null;
    const entry = (await git.readTree({ fs, dir: this.dir, oid: rootTree })).tree.find(
      (e) => e.path === CATALOG_JSON_PATH && e.type === "blob",
    );
    if (!entry) return null;
    return (await git.readBlob({ fs, dir: this.dir, oid: entry.oid })).blob;
  }

  private async commit(v: MirrorVersionInput, tree: string, tagName: string): Promise<string> {
    const baseTree = this.head
      ? (await git.readCommit({ fs, dir: this.dir, oid: this.head })).commit.tree
      : null;
    const withSkill = await this.setPath(baseTree, ["skills", v.name], {
      mode: TREE,
      path: v.name,
      type: "tree",
      oid: tree,
    });
    // Bytes are the package's: no line-ending conversion on checkout (docs/skill-package.md).
    const withAttributes = await this.setPath(withSkill, ["skills", ".gitattributes"], {
      mode: BLOB,
      path: ".gitattributes",
      type: "blob",
      oid: await git.writeBlob({ fs, dir: this.dir, blob: GITATTRIBUTES }),
    });
    const { after: catalog } = await this.nextCatalog(baseTree, this.catalogEntry(v, tagName));
    const root = await this.setPath(withAttributes, [CATALOG_JSON_PATH], {
      mode: BLOB,
      path: CATALOG_JSON_PATH,
      type: "blob",
      oid: await git.writeBlob({ fs, dir: this.dir, blob: catalog }),
    });
    return this.commitTree(root, [
      `${v.name} v${v.semver}`,
      "",
      this.labels.about,
      "",
      this.trailer(v),
      `Kobe-Runtime-Hash: ${v.runtimeHash}`,
      `Kobe-Package-Hash: ${v.packageHash}`,
      "",
    ]);
  }

  private async pushTag(v: MirrorVersionInput, tagName: string, commit: string): Promise<void> {
    const tagOid = await git.writeTag({
      fs,
      dir: this.dir,
      tag: {
        object: commit,
        type: "commit",
        tag: tagName,
        tagger: this.signature(),
        message: [
          `${v.name} ${v.semver}`,
          "",
          this.trailer(v),
          `Kobe-Runtime-Hash: ${v.runtimeHash}`,
          `Kobe-Package-Hash: ${v.packageHash}`,
          "",
        ].join("\n"),
      },
    });
    const ref = `refs/tags/${tagName}`;
    await this.setRef(ref, tagOid);
    await this.push(ref);
    this.tags.set(ref, { oid: tagOid, peeled: commit });
  }

  /** Pushes one ref, never forced; a refusal by the remote is an error. */
  private async push(ref: string): Promise<void> {
    const result = await git.push({
      fs,
      http: this.remote.http,
      dir: this.dir,
      url: this.remote.url,
      ref,
      remoteRef: ref,
      force: false,
    });
    const status = result.refs?.[ref];
    if (!result.ok || (status && !status.ok))
      throw new Error(`the remote refused ${ref}: ${status?.error ?? result.error ?? "unknown"}`);
  }
}
