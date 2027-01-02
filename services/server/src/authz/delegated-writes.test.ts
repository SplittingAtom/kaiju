import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { delegationEnv } from "../kaiju-mcp/delegation.js";
import { memberWritesOnly } from "./delegated-writes.js";

const app = new Hono();
app.use("/v1/*", memberWritesOnly());
app.all("*", (c) => c.text("ok"));
const agent = delegationEnv({
  userId: "u",
  teamId: "t",
  runId: "r",
  threadId: "c",
  toolCallId: "x",
});
const ask = (method: string, path: string, env?: object) => app.request(path, { method }, env);
const status = async (method: string, path: string, env?: object) =>
  (await ask(method, path, env)).status;
const ID = "0000000a-0000-4000-8000-000000000001";

describe("memberWritesOnly (KOBE-1214)", () => {
  it("refuses an agent's writes and lets its reads and every request of a member pass", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "QUERY"]) {
      for (const path of ["/v1/projects", "/v1/projects/p/files", "/v1/added-later", "/v1"]) {
        expect(await status(method, path, agent), `${method} ${path}`).toBe(403);
        expect(await status(method, path), `${method} ${path}`).toBe(200);
      }
    }
    expect(await status("GET", "/v1/projects/p", agent)).toBe(200);
  });

  it("lets an agent through on exactly the method and route on the list", async () => {
    expect(await status("PUT", `/v1/team/connectors/${ID}`, agent)).toBe(200);
    expect(await status("PUT", `/v1/team/connectors/${ID.toUpperCase()}`, agent)).toBe(200);
    expect(await status("PUT", "/v1/team/egress/domains/%2A.example.com", agent)).toBe(200);
    for (const [method, path] of [
      ["POST", `/v1/team/connectors/${ID}`],
      ["PUT", `/v1/team/connectors/${ID}/`],
      ["PUT", `/v1/team/connectors/${ID}/app-grants`],
      ["PUT", `/v1//team/connectors/${ID}`],
      ["PUT", "/v1/team/connectors/kaiju"],
      ["PUT", "/v1/team/connectors/"],
      ["PUT", "/v1/team/egress/domains/"],
      ["PUT", "/v1/team/egress/domains/a.example.com/headers"],
    ] as const)
      expect(await status(method, path, agent), `${method} ${path}`).toBe(403);
  });

  it("keeps Memory's own answer", async () => {
    for (const path of ["/v1/memory", "/v1/memory/semantic/items", "/v1/site/memory/proposals/x"])
      expect(await (await ask("POST", path, agent)).json(), path).toMatchObject({
        code: "memory_not_allowed",
      });
    expect(await (await ask("POST", "/v1/memory-x", agent)).json()).toMatchObject({
      code: "member_session_required",
    });
  });
});
