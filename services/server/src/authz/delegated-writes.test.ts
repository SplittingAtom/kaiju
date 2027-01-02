import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { delegationEnv } from "../kaiju-mcp/delegation.js";
import { memberWritesOnly } from "./delegated-writes.js";

const app = new Hono();
app.use(
  "/v1/projects/*",
  memberWritesOnly([{ method: "POST", path: "/projects/:id/opened", why: "a test" }]),
);
app.all("*", (c) => c.text("ok"));
const agent = delegationEnv({
  userId: "u",
  teamId: "t",
  runId: "r",
  threadId: "c",
  toolCallId: "x",
});
const status = async (method: string, path: string, env?: object) =>
  (await app.request(path, { method }, env)).status;

describe("memberWritesOnly (KOBE-1214)", () => {
  it("refuses an agent's writes and lets its reads and every request of a member pass", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "QUERY"]) {
      expect(await status(method, "/v1/projects", agent), method).toBe(403);
      expect(await status(method, "/v1/projects/p/files", agent), method).toBe(403);
      expect(await status(method, "/v1/projects/p/files"), method).toBe(200);
    }
    expect(await status("GET", "/v1/projects/p", agent)).toBe(200);
  });

  it("lets an agent through on exactly the method and route that was reviewed", async () => {
    expect(await status("POST", "/v1/projects/p/opened", agent)).toBe(200);
    for (const [method, path] of [
      ["DELETE", "/v1/projects/p/opened"],
      ["POST", "/v1/projects/p/opened/"],
      ["POST", "/v1/projects/p/opened/more"],
      ["POST", "/v1/projects//opened"],
      ["POST", "/v1/projects/p/files"],
    ] as const)
      expect(await status(method, path, agent), `${method} ${path}`).toBe(403);
  });
});
