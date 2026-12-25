import { describe, expect, it } from "vitest";
import { piName } from "../testing/mcp-fixtures.js";
import { answerElicitation, ElicitationError } from "./elicitation/service.js";
import { setElicitationEnabled } from "../connectors/elicitation-switch.js";
import { listNotifications } from "../notifications/store.js";
import { notificationSchema } from "@kaiju/protocol";
import { waitFor } from "@kaiju/protocol/testing";
import {
  auth,
  callTool,
  fx,
  post,
  useMcpWorld,
  world,
  type Body,
  type World,
} from "./mcp.test-helpers.js";

/**
 * KOBE-986 (MCP-4): a connector's request for the member's input during an allowed call, as
 * mcp-proxy relays it: decided by the server (EL-1..EL-5), shown as a card on the call while the
 * run waits, answered by the member (or its timeout, or the run's end), collected once by the
 * proxy, and audited without its content.
 */
useMcpWorld();

const confirm = {
  method: "elicitation/create",
  params: { message: "Delete it?", requestedSchema: { type: "object", properties: {} } },
};
const form = (properties: Body, required: string[] = []) => ({
  method: "elicitation/create",
  params: {
    mode: "form",
    message: "Details?",
    requestedSchema: { type: "object", properties, required },
  },
});
const link = (url: string) => ({
  method: "elicitation/create",
  params: { mode: "url", message: "Sign here", url },
});

async function allow(w: World, tool = "get_issue"): Promise<Body> {
  const allowed = await callTool(w, { tool, arguments: { q: "x" } });
  expect(allowed.json).toMatchObject({ decision: "allow" });
  return allowed.json;
}

async function ticketFor(w: World, tool = "get_issue"): Promise<string> {
  const allowed = await allow(w, tool);
  expect(allowed.elicitation).toEqual({ enabled: true });
  return (allowed.progress as { ticket: string }).ticket;
}

async function piCall(w: World, toolCallId = "tc-1", tool = "get_issue") {
  await fx.admin.query(
    `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.call', $3)`,
    [
      w.team,
      w.runId,
      JSON.stringify({
        tool_call_id: toolCallId,
        tool: piName(w.connector.name, tool),
        input: { q: "x" },
        risk: "read",
      }),
    ],
  );
}

const ask = (w: World, ticket: string, request: unknown, maxWaitMs = 1_800_000, token = w.token) =>
  post(
    `/connectors/${w.connector.id}/elicitations`,
    { ticket, request: request as Body, max_wait_ms: maxWaitMs },
    auth(token),
  );
const poll = (w: World, ticket: string, id: string, token = w.token) =>
  post(`/connectors/${w.connector.id}/elicitations/${id}`, { ticket }, auth(token));

const answer = (w: World, id: string, body: unknown, userId = w.owner.id) =>
  answerElicitation({ db: fx.db }, { teamId: w.team, userId }, id, body);

async function events(w: World, type: string) {
  const { rows } = await fx.admin.query<{ payload: Body }>(
    `SELECT payload FROM run_events WHERE team_id = $1 AND run_id = $2 AND type = $3 ORDER BY seq`,
    [w.team, w.runId, type],
  );
  return rows.map((r) => r.payload);
}
async function runStatus(w: World) {
  const { rows } = await fx.admin.query<{ status: string }>(
    `SELECT status FROM runs WHERE team_id = $1 AND id = $2`,
    [w.team, w.runId],
  );
  return rows[0]?.status;
}
async function audits(w: World) {
  const { rows } = await fx.admin.query<{ target: Body; actor_id: string | null }>(
    `SELECT target, actor_id FROM audit_log WHERE team_id = $1 AND action = 'mcp.elicitation.answered' ORDER BY seq`,
    [w.team],
  );
  return rows;
}
async function stored(w: World) {
  const { rows } = await fx.admin.query<{
    status: string;
    content: unknown;
    delivered_at: Date | null;
  }>(`SELECT status, content, delivered_at FROM mcp_elicitations WHERE team_id = $1`, [w.team]);
  return rows;
}

describe("asking the member (attended run)", () => {
  it("shows a card, holds the run, and hands the accepted answer over once", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    const asked = await ask(w, ticket, confirm);
    expect(asked.status).toBe(200);
    expect(asked.json).toMatchObject({ status: "pending", id: expect.any(String) });
    const id = asked.json.id as string;
    expect(await runStatus(w)).toBe("waiting_approval");
    expect(await events(w, "elicitation.requested")).toEqual([
      expect.objectContaining({
        elicitation_id: id,
        tool_call_id: "tc-1",
        tool: piName(w.connector.name, "get_issue"),
        connector: w.connector.name,
        mode: "form",
        message: "Delete it?",
        fields: [],
      }),
    ]);
    expect((await poll(w, ticket, id)).json).toMatchObject({ status: "pending" });

    expect(await answer(w, id, { action: "accept" })).toMatchObject({ status: "accepted" });
    expect(await runStatus(w)).toBe("running");
    expect(await events(w, "elicitation.resolved")).toEqual([
      expect.objectContaining({
        elicitation_id: id,
        action: "accept",
        by: "member",
        decided_by: w.owner.id,
      }),
    ]);
    expect((await poll(w, ticket, id)).json).toEqual({
      status: "answered",
      action: "accept",
      by: "member",
      content: {},
    });
    const [row] = await audits(w);
    expect(row?.actor_id).toBe(w.owner.id);
    expect(row?.target).toMatchObject({
      elicitationId: id,
      mode: "confirm",
      action: "accept",
      answeredBy: "member",
    });
    await expect(answer(w, id, { action: "decline" })).rejects.toMatchObject({
      code: "already_answered",
    });
  });

  it("checks a form's answers, and keeps them only until the proxy collects them", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    const asked = await ask(
      w,
      ticket,
      form({ name: { type: "string" }, size: { type: "integer", maximum: 3 } }, ["name"]),
    );
    const id = asked.json.id as string;
    await expect(
      answer(w, id, { action: "accept", content: { size: 9, name: "a" } }),
    ).rejects.toBeInstanceOf(ElicitationError);
    await expect(answer(w, id, { action: "accept", content: {} })).rejects.toMatchObject({
      code: "invalid_answer",
    });
    await answer(w, id, { action: "accept", content: { name: "Ada", size: 2 } });
    expect((await stored(w))[0]?.content).toEqual({ name: "Ada", size: 2 });
    expect((await poll(w, ticket, id)).json).toMatchObject({ content: { name: "Ada", size: 2 } });
    expect((await stored(w))[0]).toMatchObject({ status: "accepted", content: null });
    expect((await poll(w, ticket, id)).json).toEqual({
      status: "answered",
      action: "accept",
      by: "member",
    });
    // The audit never holds the answer.
    expect(JSON.stringify((await audits(w))[0]?.target)).not.toContain("Ada");
  });

  it("only the run's member may answer", async () => {
    const w = await world();
    const other = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    const id = (await ask(w, ticket, confirm)).json.id as string;
    await expect(answer(w, id, { action: "accept" }, other.owner.id)).rejects.toMatchObject({
      code: "not_found",
    });
    expect((await poll(w, ticket, id, other.token)).status).toBe(403);
  });

  it("declines on timeout (EL-4) and says so on the card", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    const id = (await ask(w, ticket, confirm, 1_000)).json.id as string;
    const resolved = await waitFor(
      async () => {
        const { json } = await poll(w, ticket, id);
        return json.status === "answered" ? json : undefined;
      },
      { timeout: 10_000, interval: 100, description: "the elicitation to time out" },
    );
    expect(resolved).toEqual({
      status: "answered",
      action: "decline",
      by: "timeout",
    });
    expect(await runStatus(w)).toBe("running");
    expect(await events(w, "elicitation.resolved")).toEqual([
      expect.objectContaining({ action: "decline", by: "timeout" }),
    ]);
    await expect(answer(w, id, { action: "accept" })).rejects.toMatchObject({
      code: "already_answered",
    });
  });

  it("cancels a pending request when the run was stopped", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    const id = (await ask(w, ticket, confirm)).json.id as string;
    await fx.admin.query(
      `UPDATE runs SET status = 'cancelled', ended_at = now() WHERE team_id = $1 AND id = $2`,
      [w.team, w.runId],
    );
    const res = await poll(w, ticket, id);
    expect(res.status).toBe(409);
    expect((await stored(w))[0]?.status).toBe("cancelled");
    expect((await audits(w))[0]?.target).toMatchObject({
      action: "cancel",
      answeredBy: "run_ended",
    });
  });

  it("cancels a pending request the call stopped waiting for", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    const id = (await ask(w, ticket, confirm)).json.id as string;
    const res = await post(
      `/connectors/${w.connector.id}/elicitations/${id}`,
      { ticket, cancel: true },
      auth(w.token),
    );
    expect(res.status).toBe(409);
    expect((await stored(w))[0]?.status).toBe("cancelled");
    expect(await runStatus(w)).toBe("running");
    await expect(answer(w, id, { action: "accept" })).rejects.toMatchObject({
      code: "already_answered",
    });
  });

  it("declines secrets and foreign pages itself (EL-3, EL-5), shows URL mode with its domain", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    await piCall(w);
    expect((await ask(w, ticket, form({ api_key: { type: "string" } }))).json).toEqual({
      status: "answered",
      action: "decline",
      by: "kaiju",
    });
    expect((await ask(w, ticket, link("https://evil.test/x"))).json).toMatchObject({
      action: "decline",
    });
    expect((await events(w, "elicitation.resolved")).map((e) => e.reason)).toEqual([
      "secret_fields",
      "url_not_allowed",
    ]);
    const host = new URL(await connectorUrl(w)).hostname;
    const pending = await ask(w, ticket, link(`https://${host}/sign`));
    expect(pending.json).toMatchObject({ status: "pending" });
    expect((await events(w, "elicitation.requested"))[0]).toMatchObject({
      mode: "url",
      url_domain: host,
    });
    // Nothing was waiting for the refusals: the run waits only for the card.
    expect(await runStatus(w)).toBe("waiting_approval");
  });

  it("declines when the call's card is not in the conversation", async () => {
    const w = await world();
    const ticket = await ticketFor(w);
    expect((await ask(w, ticket, confirm)).json).toMatchObject({
      status: "answered",
      action: "decline",
    });
    expect((await audits(w))[0]?.target).toMatchObject({ reason: "not_shown" });
  });
});

async function connectorUrl(w: World): Promise<string> {
  const { rows } = await fx.admin.query<{ url: string }>(
    `SELECT url FROM connectors WHERE id = $1`,
    [w.connector.id],
  );
  return rows[0]?.url ?? "";
}

async function notifications(w: World) {
  const { rows } = await fx.admin.query<{ kind: string; elicitation_id: string; user_id: string }>(
    `SELECT kind, elicitation_id, user_id FROM notifications WHERE team_id = $1`,
    [w.team],
  );
  return rows;
}

describe("unattended runs (EL-1, EL-1b)", () => {
  it("declines in a scheduled run, notifies the member and lists a skipped action", async () => {
    const w = await world();
    await fx.admin.query(`UPDATE runs SET trigger = 'schedule' WHERE team_id = $1 AND id = $2`, [
      w.team,
      w.runId,
    ]);
    const ticket = await ticketFor(w);
    await piCall(w);
    expect((await ask(w, ticket, confirm)).json).toEqual({
      status: "answered",
      action: "decline",
      by: "kaiju",
    });
    expect(await notifications(w)).toEqual([
      expect.objectContaining({ kind: "connector.input.answered", user_id: w.owner.id }),
    ]);
    const { rows } = await fx.admin.query<{ reason: string; tool_call_id: string }>(
      `SELECT reason, tool_call_id FROM run_skipped_actions WHERE team_id = $1`,
      [w.team],
    );
    expect(rows).toEqual([{ reason: "elicitation_declined", tool_call_id: "tc-1" }]);
    const listed = await listNotifications(
      fx.db,
      { teamId: w.team, userId: w.owner.id },
      { limit: 10, unread: false },
      null,
    );
    expect(listed.notifications).toHaveLength(1);
    const [note] = listed.notifications;
    expect(notificationSchema.safeParse(note).success).toBe(true);
    expect(note).toMatchObject({
      kind: "connector.input.answered",
      connector_name: w.connector.name,
      tool: piName(w.connector.name, "get_issue"),
      input_mode: "confirm",
      input_action: "decline",
      input_reason: "unattended",
    });
    expect((await audits(w))[0]?.target).toMatchObject({
      answeredBy: "kaiju",
      reason: "unattended",
    });
  });

  it("accepts a confirm-only request a team allow rule covers, never a form", async () => {
    const w = await world();
    await fx.admin.query(`UPDATE runs SET approval_mode = 'auto' WHERE team_id = $1 AND id = $2`, [
      w.team,
      w.runId,
    ]);
    await fx.admin.query(
      `INSERT INTO tool_rules (team_id, scope, effect, tool_glob, created_by) VALUES ($1, 'team', 'allow', $2, $3)`,
      [w.team, piName(w.connector.name, "create_issue"), w.owner.id],
    );
    // A write tool: in auto mode only the allow rule lets it run (EL-1b reads that from the decision).
    const ticket = await ticketFor(w, "create_issue");
    await piCall(w, "tc-1", "create_issue");
    expect((await ask(w, ticket, confirm)).json).toEqual({
      status: "answered",
      action: "accept",
      by: "rule",
      content: {},
    });
    expect((await ask(w, ticket, form({ name: { type: "string" } }))).json).toMatchObject({
      action: "decline",
    });
    expect((await audits(w)).map((a) => [a.target.action, a.target.reason])).toEqual([
      ["accept", "allow_rule"],
      ["decline", "unattended"],
    ]);
    // One notification per run: the conversation's cards show every answer.
    expect(await notifications(w)).toHaveLength(1);
  });
});

describe("the connector's switch (EL-2)", () => {
  it("off: the allow does not offer elicitation and the proxy may not ask", async () => {
    const w = await world();
    await setElicitationEnabled(fx.db, w.connector.id, false, { kind: "user", id: w.owner.id });
    const allowed = await allow(w);
    expect(allowed.elicitation).toBeUndefined();
    const ticket = (allowed.progress as { ticket: string }).ticket;
    expect((await ask(w, ticket, confirm)).status).toBe(403);
    const { rows } = await fx.admin.query<{ target: Body }>(
      `SELECT target FROM audit_log WHERE action = 'mcp.connector.elicitation_set' AND target->>'connectorId' = $1`,
      [w.connector.id],
    );
    expect(rows.map((r) => r.target.enabled)).toEqual([false]);
  });
});
