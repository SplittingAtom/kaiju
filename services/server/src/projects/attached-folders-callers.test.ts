import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Who attaches shared folders and who marks one for new conversations (KOBE-1208, SE4). The routes
 * refuse an agent acting for its member; a new caller elsewhere would go around that, so it is
 * listed here with its reason.
 */
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const sources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter((f) => f.endsWith(".ts") && !/\.test\.ts$|^testing\//.test(f));
const naming = (pattern: RegExp) =>
  sources
    .filter((f) =>
      pattern.test(
        readFileSync(`${ROOT}${f}`, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, ""),
      ),
    )
    .sort();

describe("who changes a shared folder's attachments and mark (KOBE-1208)", () => {
  it("only the member's route marks a folder; archiving only ends the mark", () => {
    expect(naming(/\b(?:markFolder|unmarkFolder)\b/)).toEqual([
      "projects/attached-folders.ts",
      "routes/attached-folders.ts",
    ]);
    expect(naming(/\b(?:attachToNew|attach_to_new)\b/)).toEqual([
      "audit/site-view.ts", // the audit event's key
      "projects/attached-folders.ts",
      "projects/marked-size.ts", // reads it: a marked folder can't grow past the limit
      "projects/member-folders.ts", // reads it: what is still marked is mounted first
      "projects/repository.ts",
      "workspace-files/events.ts", // reads it: open pages hear that a mark changed
    ]);
  });

  it("only reviewed files attach or detach", () => {
    expect(
      naming(
        /\b(?:attachToProject|detachFromProject|attachToThread|detachFromThread|attachAtCreation|attachMarkedFolders|copyThreadFolders)\b/,
      ),
    ).toEqual([
      "projects/attached-folders.ts",
      "routes/attached-folders.ts",
      "routes/threads/create.ts",
      "threads/fork.ts",
      "threads/mutations.ts",
    ]);
  });

  it("only reviewed files name the attachment tables", () => {
    expect(
      naming(
        /\b(?:threadAttachedFolders|projectAttachedFolders|thread_attached_folders|project_attached_folders)\b/,
      ),
    ).toEqual([
      "projects/attached-folders.ts",
      "projects/member-folders.ts",
      "projects/mounts.ts",
      "workspace-files/events.ts", // reads it: open pages hear that an attachment changed
    ]);
  });
});
