import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * The Workspace's storage lock is the last lock of a transaction (KOBE-1219, `lockTeamStorage`).
 * Every server source that takes it is listed here with the reason it keeps to that; a new one has
 * to be checked first.
 */
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CALLERS: Readonly<Record<string, string>> = {
  "uploads/quota.ts": "the lock and the checks under it",
  "projects/storage.ts": "checkLimitsAfterWrite: after the write and its audit row",
  "projects/uploads.ts": "stageUpload: its first lock, then only its own new row; no audit row",
  "workspace-files/upload.ts": "last step",
  "workspace-files/save.ts": "last step",
  "uploads/store.ts": "last step",
  "uploads/attach.ts": "checkStorage: the last step of the submit transaction",
  "files/share.ts": "last step",
  "apps/results-store.ts": "after prepare(), which takes the other locks; then only new rows",
  "workspace-sync/quota.ts": "withTeamStorage: see the next list",
};
/** `sync.quota` takes it too: only for pushes, which hold their workspace and audit nothing. */
const SYNC_QUOTA = ["workspace-sync/store.ts"];

const sources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter((f) => f.endsWith(".ts") && !/\.test\.ts$|^testing\//.test(f));
const naming = (pattern: RegExp) =>
  sources
    .filter((f) =>
      pattern.test(readFileSync(`${ROOT}${f}`, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")),
    )
    .sort();

it("only reviewed files take the team's storage lock", () => {
  expect(naming(/\b(?:lockTeamStorage|checkTeamStorage|teamStorageAllows)\b/)).toEqual(
    Object.keys(CALLERS).sort(),
  );
  expect(naming(/\b(?:sync|ctx)\.quota\(/)).toEqual(SYNC_QUOTA);
});
