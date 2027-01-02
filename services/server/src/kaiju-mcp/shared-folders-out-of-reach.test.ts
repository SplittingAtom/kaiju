import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * KOBE-1214 (Shared Folders SE4): no Kaiju tool calls a route of projects, shared folders,
 * conversations or My files, so an agent reaches a shared folder only through `save_shared_files`,
 * `delete_shared_files` and `propose_file_edit`, which the policy decides. The routes that share,
 * attach, archive or change people also refuse an agent themselves (`folder-context.db.test.ts`);
 * those that save, restore, revert or create a folder don't, and rest on this.
 */
const ROUTE = /["'`]\/(?:v1\/)?(?:projects|threads|workspace)(?![\w-])/;

const sources = (readdirSync(import.meta.dirname, { recursive: true }) as string[])
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => [f, readFileSync(join(import.meta.dirname, f), "utf8")] as const);

describe("the Kaiju tools", () => {
  it("call no route that touches a shared folder, a conversation or My files", () => {
    expect(sources.filter(([, text]) => ROUTE.test(text)).map(([f]) => f)).toEqual([]);
  });

  it("are all looked at, and such a route would be found", () => {
    expect(sources.some(([, text]) => text.includes('"/team/members"'))).toBe(true);
    for (const route of [
      '"/projects"',
      "`/projects/${id}/save`",
      "'/v1/threads'",
      '"/workspace/files"',
    ])
      expect(ROUTE.test(route), route).toBe(true);
  });
});
