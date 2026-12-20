import { describe, expect, it } from "vitest";
import { piName } from "../../testing/mcp-fixtures.js";
import { auth, callTool, fx, post, useMcpWorld, world, type World } from "../mcp.test-helpers.js";
import { PROXY_STALE_MS, sweepStrandedElicitations } from "./sweep.js";

/** KOBE-1025: a request whose mcp-proxy stopped polling is cancelled by the sweep, once. */
useMcpWorld();

const confirm = {
  method: "elicitation/create",
  params: { message: "Delete it?", requestedSchema: { type: "object", properties: {} } },
};

async function pending(w: World): Promise<{ id: string; ticket: string }> {
  const allowed = await callTool(w, { tool: "get_issue", arguments: { q: "x" } });
  const ticket = (allowed.json.progress as { ticket: string }).ticket;
  await fx.admin.query(
    `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.call', $3)`,
    [
      w.team,
      w.runId,
      JSON.stringify({
        tool_call_id: "tc-1",
        tool: piName(w.connector.name, "get_issue"),
        input: { q: "x" },
        risk: "read",
      }),
    ],
  );
  const asked = await post(
    `/connectors/${w.connector.id}/elicitations`,
    { ticket, request: confirm, max_wait_ms: 1_800_000 },
    auth(w.token),
  );
  expect(asked.json).toMatchObject({ status: "pending" });
  return { id: asked.json.id as string, ticket };
}

const age = (w: World, id: string, ms: number) =>
  fx.admin.query(
    `UPDATE mcp_elicitations SET created_at = now() - make_interval(secs => $3),
            proxy_polled_at = NULL WHERE team_id = $1 AND id = $2`,
    [w.team, id, ms / 1000],
  );

const state = async (w: World) =>
  (
    await fx.admin.query<{ status: string; answered_by: string | null }>(
      `SELECT status, answered_by FROM mcp_elicitations WHERE team_id = $1`,
      [w.team],
    )
  ).rows[0];
const count = async (w: World, type: string, action?: string) =>
  (
    await fx.admin.query(
      `SELECT 1 FROM ${action ? "audit_log" : "run_events"} WHERE team_id = $1 AND ${
        action ? "action" : "type"
      } = $2`,
      [w.team, action ?? type],
    )
  ).rowCount;

describe("sweepStrandedElicitations", () => {
  it("cancels a request nobody polls for, once, and resumes the run", async () => {
    const w = await world();
    const { id } = await pending(w);
    await age(w, id, PROXY_STALE_MS + 5_000);
    expect(await sweepStrandedElicitations(fx.db)).toBe(1);
    expect(await state(w)).toMatchObject({ status: "cancelled", answered_by: "kaiju" });
    expect(await count(w, "elicitation.resolved")).toBe(1);
    expect(await count(w, "", "mcp.elicitation.answered")).toBe(1);
    const run = await fx.admin.query<{ status: string }>(`SELECT status FROM runs WHERE id = $1`, [
      w.runId,
    ]);
    expect(run.rows[0]?.status).toBe("running");
    expect(await sweepStrandedElicitations(fx.db)).toBe(0);
    expect(await count(w, "elicitation.resolved")).toBe(1);
  });

  it("leaves a fresh request, and one the proxy polled lately, alone", async () => {
    const w = await world();
    const { id, ticket } = await pending(w);
    expect(await sweepStrandedElicitations(fx.db)).toBe(0);
    await age(w, id, PROXY_STALE_MS + 5_000);
    const polled = await post(
      `/connectors/${w.connector.id}/elicitations/${id}`,
      { ticket },
      auth(w.token),
    );
    expect(polled.json).toMatchObject({ status: "pending" });
    expect(await sweepStrandedElicitations(fx.db)).toBe(0);
    expect((await state(w))?.status).toBe("pending");
  });

  it("two sweepers cancel it only once", async () => {
    const w = await world();
    const { id } = await pending(w);
    await age(w, id, PROXY_STALE_MS + 5_000);
    const counts = await Promise.all([
      sweepStrandedElicitations(fx.db),
      sweepStrandedElicitations(fx.db),
    ]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await count(w, "elicitation.resolved")).toBe(1);
    expect(await count(w, "", "mcp.elicitation.answered")).toBe(1);
  });
});
