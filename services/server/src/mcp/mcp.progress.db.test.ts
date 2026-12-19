import { describe, expect, it } from "vitest";
import { piName } from "../testing/mcp-fixtures.js";
import { auth, callTool, fx, post, useMcpWorld, world, type World } from "./mcp.test-helpers.js";

/**
 * KOBE-985 (MCP-3): the allow carries a progress ticket; the proxy's progress reports become
 * `tool.progress` events on the one open matching call, and the answer says whether the run
 * goes on (409 once it was stopped, so the proxy cancels the call upstream).
 */
useMcpWorld();

const report = (w: World, body: Record<string, unknown>, token = w.token) =>
  post(`/connectors/${w.connector.id}/progress`, body, auth(token));

async function ticketFor(w: World, input: Record<string, unknown> = { q: "x" }): Promise<string> {
  const allowed = await callTool(w, { tool: "get_issue", arguments: input });
  expect(allowed.json).toMatchObject({ decision: "allow" });
  const progress = allowed.json.progress as { ticket: string } | undefined;
  expect(progress?.ticket).toEqual(expect.any(String));
  return progress?.ticket ?? "";
}

async function piCall(w: World, toolCallId: string, input: Record<string, unknown>) {
  await fx.admin.query(
    `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.call', $3)`,
    [
      w.team,
      w.runId,
      JSON.stringify({
        tool_call_id: toolCallId,
        tool: piName(w.connector.name, "get_issue"),
        input,
        risk: "read",
      }),
    ],
  );
}

async function progressEvents(w: World) {
  const { rows } = await fx.admin.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM run_events WHERE team_id = $1 AND run_id = $2 AND type = 'tool.progress'
      ORDER BY seq`,
    [w.team, w.runId],
  );
  return rows.map((r) => r.payload);
}

describe("progress reports", () => {
  it("puts progress on the open call's card and says the run goes on", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    // Before Pi's tool.call is in, nothing can be shown: still active.
    expect((await report(w, { ticket, progress: 1 })).status).toBe(202);
    await piCall(w, "tc-1", { q: "x" });
    const res = await report(w, { ticket, progress: 2, total: 5, message: "Searching" });
    expect(res.status).toBe(202);
    expect(res.json).toEqual({ status: "active" });
    // A bare check writes nothing.
    expect((await report(w, { ticket })).status).toBe(202);
    expect(await progressEvents(w)).toEqual([
      {
        tool_call_id: "tc-1",
        tool: piName(w.connector.name, "get_issue"),
        progress: 2,
        total: 5,
        message: "Searching",
      },
    ]);
  });

  it("shows nothing while identical calls are open, and skips calls that have their result", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w, "tc-a", { q: "x" });
    await piCall(w, "tc-b", { q: "x" });
    await piCall(w, "tc-other", { q: "y" });
    expect((await report(w, { ticket, progress: 1 })).status).toBe(202);
    await fx.admin.query(
      `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.result', $3)`,
      [
        w.team,
        w.runId,
        JSON.stringify({
          tool_call_id: "tc-a",
          tool: piName(w.connector.name, "get_issue"),
          is_error: false,
          preview: "",
          truncated: false,
        }),
      ],
    );
    expect((await report(w, { ticket, progress: 2 })).status).toBe(202);
    expect((await progressEvents(w)).map((p) => [p.tool_call_id, p.progress])).toEqual([
      ["tc-b", 2],
    ]);
  });

  it("answers 409 once the run was stopped", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await fx.admin.query(
      `UPDATE runs SET status = 'cancelled', ended_at = now(), stop_mode = 'abort',
              stop_requested_at = now()
        WHERE team_id = $1 AND id = $2`,
      [w.team, w.runId],
    );
    const res = await report(w, { ticket, progress: 1 });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("run_not_active");
    expect(await progressEvents(w)).toEqual([]);
  });

  it("refuses another sandbox's ticket, a forged one, another connector and bad bodies", async () => {
    const w = await world();
    const other = await world();
    const ticket = await ticketFor(w);
    expect((await report(w, { ticket, progress: 1 }, other.token)).status).toBe(403);
    expect((await report(w, { ticket: `${ticket}x`, progress: 1 })).status).toBe(403);
    const elsewhere = await post(
      `/connectors/${other.connector.id}/progress`,
      { ticket, progress: 1 },
      auth(w.token),
    );
    expect(elsewhere.status).toBe(403);
    for (const bad of [
      { ticket, progress: -1 },
      { ticket, total: 0 },
      { ticket, message: "x".repeat(501) },
      { ticket, input: {} },
      { progress: 1 },
    ]) {
      expect((await report(w, bad)).status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
  });
});
