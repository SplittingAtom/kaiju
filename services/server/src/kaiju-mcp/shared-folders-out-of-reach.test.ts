import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MEMBER_WRITE_AREAS } from "../authz/delegated-writes.js";

/**
 * KOBE-1214 (Shared Folders SE4): no Kaiju tool calls a route of projects, shared folders,
 * conversations, My files, approvals or the policy rules. An agent reaches a shared folder only
 * through `save_shared_files`, `delete_shared_files` and `propose_file_edit`, which the policy decides,
 * and never decides its own approvals. The routes refuse its writes themselves too
 * (`authz/delegated-writes.ts`); a tool that needs one goes on that file's reviewed list.
 */
const ROUTE = new RegExp(
  `["'\`]/(?:v1/)?(?:${MEMBER_WRITE_AREAS.map((a) => a.slice(1)).join("|")})(?![\\w-])`,
);

const sources = (readdirSync(import.meta.dirname, { recursive: true }) as string[])
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => [f, readFileSync(join(import.meta.dirname, f), "utf8")] as const);

describe("the Kaiju tools", () => {
  it("call no route that touches a shared folder, a conversation, My files, an approval or a rule", () => {
    expect(sources.filter(([, text]) => ROUTE.test(text)).map(([f]) => f)).toEqual([]);
  });

  it("are all looked at, and such a route would be found", () => {
    expect(sources.some(([, text]) => text.includes('"/team/members"'))).toBe(true);
    for (const route of [
      '"/projects"',
      "`/projects/${id}/save`",
      "'/v1/threads'",
      '"/workspace/files"',
      "`/approvals/${id}`",
      '"/me/approvals/remembered"',
      '"/team/policy/rules"',
      "'/v1/site/policy/settings'",
    ])
      expect(ROUTE.test(route), route).toBe(true);
  });
});
