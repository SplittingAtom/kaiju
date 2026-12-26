import { createHash } from "node:crypto";
import { GitHostError } from "../../git-hosts/adapter.js";
import type { BlobStore } from "../../retention/blobs.js";
import { gitattributesRefusal, isGitattributes, pathRefusal } from "../conversion/paths.js";
import { buildRunGitContext, gitCommitEmailMode } from "../sandbox-git.js";
import { commitContent, gitObjectId, writeLoose } from "./objects.js";
import { editTree, TreeMismatch, type FileEdit } from "./tree-edit.js";
import { stop, type Built, type Changes, type Context } from "./types.js";

/**
 * The blobs of the changed files, written loose (path → edit), and the three-way check's base
 * (path → the blob id of Kaiju's base version, null for an added file).
 */
export async function blobs(ctx: Context): Promise<Changes> {
  const store = ctx.deps.commit.blobs;
  if (!store) throw stop("storage_failed");
  const copied = new Map(ctx.plan.copies.map((c) => [c.sha256, c.source]));
  const edits = new Map<string, FileEdit>();
  const expected = new Map<string, string | null>();
  for (const change of ctx.plan.changes) {
    const problem = pathRefusal(change.path);
    if (problem !== undefined && change.change !== "deleted") {
      throw stop("invalid_path", `The git host would refuse this name: ${problem}.`, {
        path: change.path,
      });
    }
    const before = ctx.base.get(change.path);
    if (before === undefined) expected.set(change.path, null);
    else {
      const old = await readObject(store, before.blobRef, before.size).catch(() => null);
      if (old === null || createHash("sha256").update(old).digest("hex") !== before.sha256) {
        throw stop("storage_failed", undefined, { path: change.path });
      }
      expected.set(change.path, gitObjectId("blob", old));
    }
    if (change.change === "deleted") {
      edits.set(change.path, null);
      continue;
    }
    const file = ctx.plan.files.get(change.path);
    if (!file) throw stop("storage_failed");
    const key = copied.get(file.sha256) ?? file.blobRef;
    const bytes = await readObject(store, key, file.size).catch(() => null);
    if (bytes === null) throw stop("storage_failed", undefined, { path: change.path });
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw stop("storage_failed", undefined, { path: change.path });
    }
    const name = change.path.split("/").pop() ?? "";
    if (isGitattributes(name)) {
      const bad = gitattributesRefusal(bytes);
      if (bad !== undefined) throw stop("invalid_path", bad, { path: change.path });
    }
    edits.set(change.path, {
      blob: await writeLoose(ctx.gitdir, "blob", bytes),
      executable: file.executable,
    });
  }
  return { edits, expected };
}

/** An object's bytes, at most `size` of them (more is a mismatch, refused). */
async function readObject(store: BlobStore, key: string, size: number): Promise<Buffer | null> {
  const object = await store.objects.get(key);
  if (!object) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of object.body) {
    const c = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += c.length;
    if (total > size) {
      object.body.destroy();
      return null;
    }
    chunks.push(c);
  }
  return Buffer.concat(chunks, total);
}

/** The changes applied to the tree of commit `onto` on the host, checked three-way (H1). */
export async function buildTree(ctx: Context, changes: Changes, onto: string): Promise<Built> {
  const objects = new Set<string>();
  for (const e of changes.edits.values()) if (e !== null) objects.add(e.blob);
  try {
    const { tree } = await editTree(
      onto,
      changes.edits,
      {
        read: async (sha) => (await ctx.adapter.readTree(ctx.repo.name, sha)).entries,
        write: async (content) => {
          const oid = await writeLoose(ctx.gitdir, "tree", content);
          objects.add(oid);
          return oid;
        },
      },
      changes.expected,
    );
    return { tree, objects: [...objects] };
  } catch (err) {
    if (err instanceof TreeMismatch) {
      ctx.deps.refreshMirror?.(ctx.req.owner.teamId, ctx.facts.repo.id);
      throw stop(
        "repo_moved",
        `${err.path} changed on the git host since your copy. Kaiju refreshes its copy; Update, then commit again.`,
      );
    }
    if (err instanceof GitHostError && err.code === "not_found") {
      ctx.deps.refreshMirror?.(ctx.req.owner.teamId, ctx.facts.repo.id);
      throw stop(
        "repo_moved",
        "The commit your copy stands on is no longer on the host. Kaiju refreshes its copy; Update, then commit again.",
      );
    }
    throw err;
  }
}

export async function writeCommitObject(
  ctx: Context,
  tree: string,
  parent: string,
): Promise<string> {
  const identity = buildRunGitContext({
    user: ctx.facts.user,
    mode: gitCommitEmailMode(ctx.facts.teamSettings),
    siteHost: new URL(ctx.deps.publicUrl).hostname,
    connections: [],
  });
  return writeLoose(
    ctx.gitdir,
    "commit",
    commitContent({
      tree,
      parent,
      author: identity.author,
      committer: identity.committer,
      at: (ctx.deps.now ?? (() => new Date()))(),
      message: ctx.req.message,
    }),
  );
}
