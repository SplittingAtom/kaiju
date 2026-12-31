import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KAIJU_ADMIN_RESULT_HIDDEN, type KaijuEvent } from "@kaiju/protocol";
import { KAIJU_MCP_MODE_KEY, withTeam } from "@kaiju/db";
import { waitForLockWaiters } from "@kaiju/db/testing";
import { appendRunEventsInTx } from "../event-stream/append.js";
import { KAIJU_ADMIN_WRITE_REASON } from "../policy/kaiju-admin-guard.js";
import { KaijuMcpHarness, type KaijuWorld } from "../testing/kaiju-mcp-harness.js";
import type { Person } from "../testing/event-stream-fixture.js";
import { publishVersion } from "../testing/publish-version.js";

/**
 * KA-6 (KOBE-623, spec kobe-admin-mcp §6–§8): what the web relies on from the server. The
 * "Admin change" card's server summary, the team level and site switch round trips, audit "via
 * agent" with a thread link only for those who may read it, and shared-thread redaction of Kaiju
 * admin results wherever a reader is served a tool's output.
 */

const h = new KaijuMcpHarness();

beforeAll(() => h.setup(), 120_000);
afterAll(() => h.teardown());
beforeEach(() => h.reset());

async function makeTeamAdmin(team: string, p: Person): Promise<void> {
  await h.fx.admin.query(
    `UPDATE team_members SET role = 'team_admin' WHERE team_id = $1 AND user_id = $2`,
    [team, p.id],
  );
}

async function makeSiteAdmin(p: Person): Promise<void> {
  await h.fx.admin.query(
    `INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`,
    [p.id],
  );
}

describe("the Admin change approval card", () => {
  it("carries the scope and the server's summary with names, never for other tools", async () => {
    const w = await h.world();
    const s = await h.sandboxFor(w.team, w.admin);
    const { rows } = await h.fx.admin.query<{ name: string }>(
      `SELECT name FROM teams WHERE id = $1`,
      [w.team],
    );
    const ask = async (
      tool: string,
      input: Record<string, unknown>,
      code: typeof KAIJU_ADMIN_WRITE_REASON | "team_ask_rule",
    ) => {
      const abort = new AbortController();
      let approvalId = "";
      const outcome = h.fx.replica(0).deps.approvals.broker.request(
        {
          teamId: w.team,
          userId: w.admin.id,
          connectionId: randomUUID(),
          runId: s.runId,
          threadId: s.threadId,
          toolCallId: `tc-${randomUUID().slice(0, 8)}`,
          tool,
          input,
          decision: {
            effect: "require_approval",
            risk: "write",
            reasons: [{ code, stage: "ask_rule", message: "asks" }],
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          },
          signal: abort.signal,
        },
        (p) => {
          approvalId = p.approvalId;
          abort.abort();
        },
      );
      await outcome;
      const { rows: events } = await h.fx.admin.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM run_events WHERE team_id = $1 AND run_id = $2
          AND type = 'approval.requested' AND payload ->> 'approval_id' = $3`,
        [w.team, s.runId, approvalId],
      );
      return events[0]?.payload;
    };
    const input = { user_id: w.target.id, from_role: "member", to_role: "team_admin" };
    const card = await ask(h.pi("team_members_set_role"), input, KAIJU_ADMIN_WRITE_REASON);
    const { rows: names } = await h.fx.admin.query<{ name: string }>(
      `SELECT name FROM users WHERE id = $1`,
      [w.target.id],
    );
    expect(card?.input).toEqual(input);
    expect(card?.admin).toEqual({
      scope: "team",
      scope_label: `Team ${rows[0]?.name}`,
      summary: `Change the role of member "${names[0]?.name}" (${w.target.id.slice(0, 8)}…): Member → Team admin`,
    });
    const plain = await ask("bash", { command: "ls" }, "team_ask_rule");
    expect(plain).toBeDefined();
    expect(plain).not.toHaveProperty("admin");
  });
});

describe("Team console › Connectors: the Kaiju level", () => {
  it("round-trips for a team admin, audited; members read it but cannot change it", async () => {
    const w = await h.world(null);
    const got = await w.admin.browser.get("/v1/team/connectors/kaiju");
    expect(got.status).toBe(200);
    expect(got.json.kaiju).toMatchObject({ name: "kaiju", mode: "admin", level: "docs" });
    expect(got.json.kaiju.docs_tools).toContain(h.pi("docs_index"));
    expect(got.json.kaiju.admin_tools).toContainEqual({
      pi_name: h.pi("team_members_set_role"),
      title: expect.any(String),
      scope: "team",
      read_only: false,
    });

    const set = await w.admin.browser.put("/v1/team/connectors/kaiju", {
      level: "read",
      expected_level: "docs",
    });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    expect(set.json.kaiju.level).toBe("read");
    expect((await w.admin.browser.get("/v1/team/connectors/kaiju")).json.kaiju.level).toBe("read");
    // The member's listing now has the admin reads the switches allow (none for a member's role).
    const stale = await w.admin.browser.put("/v1/team/connectors/kaiju", {
      level: "read_write",
      expected_level: "docs",
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("changed_since_approval");

    expect((await w.member.browser.get("/v1/team/connectors/kaiju")).status).toBe(200);
    const refused = await w.member.browser.put("/v1/team/connectors/kaiju", {
      level: "read_write",
    });
    expect(refused.status).toBe(403);
    const bad = await w.admin.browser.put("/v1/team/connectors/kaiju", { level: "all" });
    expect(bad.status).toBe(400);
    // The pre-rename path and response key, served for one release (KOBE-826, KOBE-754).
    const legacy = await w.admin.browser.get("/v1/team/connectors/kobe");
    expect(legacy.status).toBe(200);
    expect(Object.keys(legacy.json)).toEqual(["kobe"]);
    expect(legacy.json.kobe.level).toBe("read");
    const legacySet = await w.admin.browser.put("/v1/team/connectors/kobe", {
      level: "docs",
      expected_level: "read",
    });
    expect(legacySet.status, JSON.stringify(legacySet.json)).toBe(200);
    expect(legacySet.json.kobe.level).toBe("docs");
    expect((await w.member.browser.put("/v1/team/connectors/kobe", { level: "read" })).status).toBe(
      403,
    );

    const { rows } = await h.fx.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'mcp.kobe.team_level_changed'`,
      [w.team],
    );
    expect(rows.map((r) => r.target)).toEqual([
      { from: "docs", to: "read" },
      { from: "read", to: "docs" },
    ]);
  });
});

describe("Site console › Settings: the Kaiju MCP switch", () => {
  it("round-trips for a site admin, audited; others are refused", async () => {
    const w = await h.world();
    await h.setSite(KAIJU_MCP_MODE_KEY, null);
    await makeSiteAdmin(w.admin);
    const before = await w.admin.browser.get("/v1/site/settings");
    expect(before.status).toBe(200);
    expect(before.json.kaijuMcpMode).toBe("docs");
    const off = await w.admin.browser.put("/v1/site/settings", { kaijuMcpMode: "off" });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    expect(off.json.kaijuMcpMode).toBe("off");
    expect((await w.admin.browser.get("/v1/team/connectors/kaiju")).json.kaiju.mode).toBe("off");
    expect((await w.admin.browser.put("/v1/site/settings", { kaijuMcpMode: "all" })).status).toBe(
      400,
    );
    // The pre-rename field names, read and accepted for one release (KOBE-826, KOBE-754); the new
    // name wins when both are sent.
    expect(off.json.kobeMcpMode).toBe("off");
    const legacy = await w.admin.browser.put("/v1/site/settings", { kobeMcpMode: "docs" });
    expect(legacy.status, JSON.stringify(legacy.json)).toBe(200);
    expect(legacy.json).toMatchObject({ kaijuMcpMode: "docs", kobeMcpMode: "docs" });
    const both = await w.admin.browser.put("/v1/site/settings", {
      kaijuMcpMode: "off",
      kobeMcpMode: "admin",
    });
    expect(both.json.kaijuMcpMode).toBe("off");
    expect(
      (await w.member.browser.put("/v1/site/settings", { kaijuMcpMode: "admin" })).status,
    ).toBe(403);
    const { rows } = await h.fx.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
        AND target ->> 'setting' = 'kaiju_mcp_mode' ORDER BY seq`,
    );
    expect(rows.at(-1)?.target).toEqual({ setting: "kaiju_mcp_mode", value: "off" });
  });
});

describe("Site console › Settings: the Kaiju admin limits (KOBE-814)", () => {
  it("shows the defaults, validates bounds, audits, and applies without a restart", async () => {
    const w = await h.world();
    await h.setSite("kaiju_mcp.reads_per_minute", null);
    await h.setSite("kaiju_mcp.writes_per_hour", null);
    await makeSiteAdmin(w.admin);
    const before = await w.admin.browser.get("/v1/site/settings");
    expect(before.json.kaijuReadsPerMinute).toBe(60);
    expect(before.json.kaijuWritesPerHour).toBe(30);
    const put = await w.admin.browser.put("/v1/site/settings", {
      kaijuReadsPerMinute: 120,
      kaijuWritesPerHour: 5,
    });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    expect(put.json.kaijuReadsPerMinute).toBe(120);
    expect(put.json.kaijuWritesPerHour).toBe(5);
    expect((await w.admin.browser.get("/v1/site/settings")).json.kaijuWritesPerHour).toBe(5);
    for (const bad of [0, -1, 10001, 1.5, "7"]) {
      const res = await w.admin.browser.put("/v1/site/settings", { kaijuReadsPerMinute: bad });
      expect(res.status, String(bad)).toBe(400);
    }
    expect(
      (await w.member.browser.put("/v1/site/settings", { kaijuWritesPerHour: 5 })).status,
    ).toBe(403);
    const { rows } = await h.fx.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
        AND target ->> 'setting' IN ('kaiju_reads_per_minute', 'kaiju_writes_per_hour')
        ORDER BY seq`,
    );
    expect(rows.map((r) => r.target)).toEqual([
      { setting: "kaiju_reads_per_minute", value: 120 },
      { setting: "kaiju_writes_per_hour", value: 5 },
    ]);
    // An unchanged value writes no second event.
    await w.admin.browser.put("/v1/site/settings", { kaijuReadsPerMinute: 120 });
    const again = await h.fx.admin.query(
      `SELECT 1 FROM audit_log WHERE target ->> 'setting' = 'kaiju_reads_per_minute'`,
    );
    expect(again.rows.length).toBe(1);
  });
});

describe("audit views: via agent", () => {
  it("names thread, run and tool call; links the thread only for those who may read it", async () => {
    const w = await h.world();
    const s = await h.sandboxFor(w.team, w.admin);
    const { out } = await h.approvedCall(s, "team_members_set_role", {
      user_id: w.target.id,
      from_role: "member",
      to_role: "team_admin",
    });
    expect(out.isError).toBeUndefined();
    const via = (body: { events: Record<string, unknown>[] }) =>
      body.events.find((e) => e.action === "identity.member.role_changed")?.viaAgent as
        Record<string, unknown> | undefined;

    const own = await w.admin.browser.get("/v1/team/audit?limit=50");
    expect(own.status).toBe(200);
    expect(via(own.json)).toMatchObject({
      threadId: s.threadId,
      runId: s.runId,
      threadOpen: true,
    });
    // The promoted target is a team admin now: the private thread is not theirs to open.
    const other = await w.target.browser.get("/v1/team/audit?limit=50");
    expect(other.status).toBe(200);
    expect(via(other.json)).toMatchObject({ threadId: s.threadId, threadOpen: false });

    // Shared with the team, the other admin may open it.
    await h.fx.admin.query(`UPDATE threads SET shared_to_team = true WHERE id = $1`, [s.threadId]);
    expect(via((await w.target.browser.get("/v1/team/audit?limit=50")).json)?.threadOpen).toBe(
      true,
    );

    // A site admin sees the record, never the thread, run or tool call (KOBE-666: the Site
    // audit view of a Workspace's events is inside the Site wall).
    const outsider = await h.fx.person(`so${randomUUID().slice(0, 4)}`);
    await makeSiteAdmin(outsider);
    const site = await outsider.browser.get(`/v1/site/audit?limit=50&teamId=${w.team}`);
    expect(site.status, JSON.stringify(site.json)).toBe(200);
    const event = (site.json as { events: Record<string, unknown>[] }).events.find(
      (e) => e.action === "identity.member.role_changed",
    );
    expect(event).toBeDefined();
    expect(via(site.json)).toBeUndefined();
    expect(JSON.stringify(event)).not.toContain(s.threadId);
    expect(JSON.stringify(event)).not.toContain(s.runId);
  });
});

describe("shared threads hide Kaiju admin results (KA6)", () => {
  const SECRET = "ana@example.test team_admin";

  async function sharedThread(w: KaijuWorld) {
    const s = await h.sandboxFor(w.team, w.admin);
    const result = (id: string, parent: string | null, tool: string, text: string) =>
      h.fx.admin.query(
        `INSERT INTO thread_entries (team_id, thread_id, entry_id, parent_id, type, payload)
         VALUES ($1, $2, $3, $4, 'message', $5)`,
        [
          w.team,
          s.threadId,
          id,
          parent,
          JSON.stringify({
            type: "message",
            id,
            message: {
              role: "toolResult",
              toolCallId: `tc-${id}`,
              toolName: tool,
              content: [{ type: "text", text }],
              details: { text },
              isError: false,
            },
          }),
        ],
      );
    await result("e1", null, h.pi("team_members_list"), SECRET);
    await result("e2", "e1", h.pi("docs_index"), "# Kaiju docs");
    await h.fx.admin.query(
      `UPDATE threads SET shared_to_team = true, leaf_entry_id = 'e2' WHERE id = $1`,
      [s.threadId],
    );
    return s;
  }

  const entry = (body: { entries: { entry_id: string }[] }, id: string) =>
    body.entries.find((e) => e.entry_id === id) as Record<string, unknown> | undefined;

  it("serves the entry list, the thread and the full output without the result", async () => {
    const w = await h.world();
    const s = await sharedThread(w);
    for (const path of [`/v1/threads/${s.threadId}`, `/v1/threads/${s.threadId}/entries`]) {
      const read = await w.member.browser.get(path);
      expect(read.status, path).toBe(200);
      expect(JSON.stringify(read.json)).not.toContain("ana@example.test");
      expect(entry(read.json, "e1")).toMatchObject({ admin_result_hidden: true });
      expect(JSON.stringify(entry(read.json, "e1"))).toContain(KAIJU_ADMIN_RESULT_HIDDEN);
      // The docs tools are never hidden, and the call itself still shows.
      expect(JSON.stringify(entry(read.json, "e2"))).toContain("# Kaiju docs");
      expect(JSON.stringify(entry(read.json, "e1"))).toContain(h.pi("team_members_list"));
    }
    const output = await w.member.browser.get(`/v1/threads/${s.threadId}/entries/e1/output`);
    expect(output.status).toBe(200);
    expect(output.json).toMatchObject({
      text: KAIJU_ADMIN_RESULT_HIDDEN,
      admin_result_hidden: true,
    });
  });

  it("shows everything to the owner and to a reader holding the tool's permission", async () => {
    const w = await h.world();
    const s = await sharedThread(w);
    const owner = await w.admin.browser.get(`/v1/threads/${s.threadId}/entries`);
    expect(JSON.stringify(owner.json)).toContain("ana@example.test");
    expect(entry(owner.json, "e1")).not.toHaveProperty("admin_result_hidden");
    await makeTeamAdmin(w.team, w.target);
    const peer = await w.target.browser.get(`/v1/threads/${s.threadId}/entries`);
    expect(JSON.stringify(peer.json)).toContain("ana@example.test");
    const out = await w.target.browser.get(`/v1/threads/${s.threadId}/entries/e1/output`);
    expect(out.json.text).toBe(SECRET);
  });

  it("keeps the result hidden in a reader's fork", async () => {
    const w = await h.world();
    const s = await sharedThread(w);
    const fork = await w.member.browser.post(`/v1/threads/${s.threadId}/fork`, {});
    expect(fork.status, JSON.stringify(fork.json)).toBe(201);
    const { rows } = await h.fx.admin.query<{ payload: unknown }>(
      `SELECT payload FROM thread_entries WHERE team_id = $1 AND thread_id = $2`,
      [w.team, fork.json.thread_id],
    );
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("ana@example.test");
    expect(JSON.stringify(rows)).toContain("# Kaiju docs");
  });

  it("hides a script's result when the script called an admin tool (KOBE-1076)", async () => {
    const w = await h.world();
    const s = await sharedThread(w);
    const script = (id: string, name: string, text: string) =>
      h.fx.admin.query(
        `INSERT INTO thread_entries (team_id, thread_id, entry_id, parent_id, type, payload)
         VALUES ($1, $2, $3, 'e2', 'message', $4)`,
        [
          w.team,
          s.threadId,
          id,
          JSON.stringify({
            type: "message",
            id,
            message: {
              role: "toolResult",
              toolCallId: `tc-${id}`,
              toolName: "codemode",
              content: [{ type: "text", text }],
              nestedCalls: { calls: [{ id: `tc-${id}/1`, name, status: "ok" }], complete: true },
              isError: false,
            },
          }),
        ],
      );
    await script("s1", h.pi("team_members_list"), SECRET);
    await script("s2", "bash", "plain output");
    const text = async (p: Person, id: string) =>
      (await p.browser.get(`/v1/threads/${s.threadId}/entries/${id}/output`)).json.text;
    expect(await text(w.member, "s1")).toBe(KAIJU_ADMIN_RESULT_HIDDEN);
    expect(await text(w.member, "s2")).toBe("plain output");
    expect(await text(w.admin, "s1")).toBe(SECRET);
    const read = await w.member.browser.get(`/v1/threads/${s.threadId}/entries`);
    expect(JSON.stringify(read.json)).not.toContain("ana@example.test");
  });

  /**
   * Script A stores an admin tool's rows (`store()`), script B returns them (`load()`) and calls
   * nothing, so B's own record names no hidden tool. `x1` is a script on another branch.
   */
  async function storedRows(w: KaijuWorld) {
    const s = await sharedThread(w);
    const add = (id: string, parent: string, type: string, payload: object) =>
      h.fx.admin.query(
        `INSERT INTO thread_entries (team_id, thread_id, entry_id, parent_id, type, payload)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [w.team, s.threadId, id, parent, type, JSON.stringify({ type, id, ...payload })],
      );
    const script = (id: string, text: string, tool?: string) => ({
      message: {
        role: "toolResult",
        toolCallId: `tc-${id}`,
        toolName: "codemode",
        content: [{ type: "text", text }],
        ...(tool === undefined
          ? {}
          : { nestedCalls: { calls: [{ id: `tc-${id}/1`, name: tool }], complete: true } }),
        isError: false,
      },
    });
    await add("p1", "e2", "message", script("p1", "before any store"));
    await add("st", "p1", "custom", {
      customType: "codemode-store",
      data: { set: { rows: SECRET }, delete: [] },
    });
    await add("a1", "st", "message", script("a1", "stored", h.pi("team_members_list")));
    await add("b1", "a1", "message", script("b1", SECRET));
    await add("x1", "e2", "message", script("x1", "another branch"));
    await h.fx.admin.query(`UPDATE threads SET leaf_entry_id = 'b1' WHERE id = $1`, [s.threadId]);
    return { ...s, script };
  }

  it("hides what a later script loads from a store, on that branch only (KOBE-1076)", async () => {
    const w = await h.world();
    const s = await storedRows(w);
    for (const path of [`/v1/threads/${s.threadId}`, `/v1/threads/${s.threadId}/entries`]) {
      const read = await w.member.browser.get(path);
      expect(JSON.stringify(read.json), path).not.toContain("ana@example.test");
      expect(entry(read.json, "b1")).toMatchObject({ admin_result_hidden: true });
      expect(JSON.stringify(entry(read.json, "p1"))).toContain("before any store");
      expect(JSON.stringify(entry(read.json, "x1"))).toContain("another branch");
    }
    const text = async (p: Person, id: string) =>
      (await p.browser.get(`/v1/threads/${s.threadId}/entries/${id}/output`)).json.text;
    expect(await text(w.member, "b1")).toBe(KAIJU_ADMIN_RESULT_HIDDEN);
    expect(await text(w.member, "p1")).toBe("before any store");
    expect(await text(w.member, "x1")).toBe("another branch");
    expect(await text(w.admin, "b1")).toBe(SECRET);
    // A page that starts after the store still knows of it.
    const store = await h.fx.admin.query<{ seq: number }>(
      `SELECT seq FROM thread_entries WHERE thread_id = $1 AND entry_id = 'a1'`,
      [s.threadId],
    );
    const late = await w.member.browser.get(
      `/v1/threads/${s.threadId}/entries?after=${store.rows[0]?.seq}`,
    );
    expect(entry(late.json, "a1")).toBeUndefined();
    expect(entry(late.json, "b1")).toMatchObject({ admin_result_hidden: true });
  });

  it("keeps a loaded value hidden in a reader's fork, not in the owner's (KOBE-1076)", async () => {
    const w = await h.world();
    const s = await storedRows(w);
    const copied = async (p: Person) => {
      const fork = await p.browser.post(`/v1/threads/${s.threadId}/fork`, {});
      expect(fork.status, JSON.stringify(fork.json)).toBe(201);
      const { rows } = await h.fx.admin.query<{ entry_id: string; payload: unknown }>(
        `SELECT entry_id, payload FROM thread_entries WHERE team_id = $1 AND thread_id = $2`,
        [w.team, fork.json.thread_id],
      );
      expect(rows.map((r) => r.entry_id).sort()).toEqual(["a1", "b1", "e1", "e2", "p1", "st"]);
      return JSON.stringify(rows);
    };
    const reader = await copied(w.member);
    expect(reader).not.toContain("ana@example.test");
    expect(reader).toContain("before any store");
    expect(await copied(w.admin)).toContain("ana@example.test");
  });

  it("hides a loaded value in a reader's event stream, live and replayed (KOBE-1076)", async () => {
    const w = await h.world();
    const s = await storedRows(w);
    const committed = (id: string, parent: string, text: string) => ({
      type: "entry.committed" as const,
      payload: {
        entry_id: id,
        parent_id: parent,
        entry_type: "message",
        payload: { type: "message", id, ...s.script(id, text) },
      },
    });
    const live = await h.fx.stream(0, w.member, s.runId);
    await withTeam(h.fx.db, w.team, (tx) =>
      appendRunEventsInTx(tx, w.team, s.runId, [
        committed("x1", "e2", "another branch"),
        committed("b1", "a1", SECRET),
        // Not stored in the thread, so nothing says what came before it (fail closed).
        committed("zz", "b1", SECRET),
      ]),
    );
    await h.fx.complete(w.team, s.runId);
    const replay = await h.fx.stream(0, w.member, s.runId);
    for (const seen of [await live.rest(), await replay.rest()].map((e) => JSON.stringify(e))) {
      expect(seen).toContain('"entry_id":"b1"');
      expect(seen).not.toContain("ana@example.test");
      expect(seen).toContain("another branch");
    }
    const owner = await h.fx.stream(0, w.admin, s.runId);
    expect(JSON.stringify(await owner.rest())).toContain("ana@example.test");
  });

  it("hides tool.result previews in a reader's event stream", async () => {
    const w = await h.world();
    const s = await sharedThread(w);
    await withTeam(h.fx.db, w.team, (tx) =>
      appendRunEventsInTx(tx, w.team, s.runId, [
        {
          type: "tool.result",
          payload: {
            tool_call_id: "tc-e1",
            tool: h.pi("team_members_list"),
            is_error: false,
            preview: SECRET,
            truncated: false,
          },
        },
      ]),
    );
    await h.fx.complete(w.team, s.runId);
    const results = async (p: Person) =>
      (await (await h.fx.stream(0, p, s.runId)).rest()).filter(
        (e): e is KaijuEvent<"tool.result"> => e.type === "tool.result",
      );
    expect((await results(w.member)).map((e) => e.payload.preview)).toEqual([
      KAIJU_ADMIN_RESULT_HIDDEN,
    ]);
    expect((await results(w.admin)).map((e) => e.payload.preview)).toEqual([SECRET]);
  });

  it("hides entry.committed tool results from a reader, live and replayed (site tool)", async () => {
    const w = await h.world();
    const s = await sharedThread(w);
    const USERS = "every user: ceo@example.test owner";
    const committed = (id: string) => ({
      type: "entry.committed" as const,
      payload: {
        entry_id: id,
        parent_id: "e2",
        entry_type: "message",
        payload: {
          type: "message",
          id,
          message: {
            role: "toolResult",
            toolCallId: `tc-${id}`,
            toolName: h.pi("site_users_list"),
            content: [{ type: "text", text: USERS }],
            details: { text: USERS },
            isError: false,
          },
        },
      },
    });
    const append = (id: string) =>
      withTeam(h.fx.db, w.team, (tx) => appendRunEventsInTx(tx, w.team, s.runId, [committed(id)]));
    // Live: the reader's stream is open before the event is written.
    const live = await h.fx.stream(0, w.member, s.runId);
    await append("e3");
    await h.fx.complete(w.team, s.runId);
    const seen = JSON.stringify(await live.rest());
    expect(seen).toContain('"entry_id":"e3"');
    expect(seen).not.toContain("ceo@example.test");
    expect(seen).toContain(KAIJU_ADMIN_RESULT_HIDDEN);
    // Replay of the stored events, from the start.
    const replay = JSON.stringify(await (await h.fx.stream(0, w.member, s.runId)).rest());
    expect(replay).not.toContain("ceo@example.test");
    expect(replay).toContain(KAIJU_ADMIN_RESULT_HIDDEN);
    // The owner sees it.
    expect(JSON.stringify(await (await h.fx.stream(0, w.admin, s.runId)).rest())).toContain(
      "ceo@example.test",
    );
  });
});

describe("the composer's Connectors list the built-in Kaiju connector", () => {
  it("always on, with the admin tools the member would get; no toggle", async () => {
    const w = await h.world("read");
    const kaijuRow = async (p: Person) =>
      (
        (await p.browser.get("/v1/threads/connectors")).json.connectors as Record<string, unknown>[]
      ).find((c) => c.builtin !== undefined);
    expect(await kaijuRow(w.admin)).toMatchObject({
      name: "kaiju",
      enabled: true,
      problem: null,
      builtin: { kind: "kaiju", admin: "read" },
    });
    expect(await kaijuRow(w.member)).toMatchObject({ builtin: { kind: "kaiju", admin: "off" } });
    await h.setLevel(w.team, "read_write");
    expect((await kaijuRow(w.admin))?.builtin).toEqual({ kind: "kaiju", admin: "read_write" });

    const s = await h.sandboxFor(w.team, w.admin);
    const id = (await kaijuRow(w.admin))?.connector_id as string;
    const off = await w.admin.browser.put(`/v1/threads/${s.threadId}/connectors/${id}`, {
      enabled: false,
    });
    expect(off.status).toBe(409);
    expect(off.json.code).toBe("connector_always_on");
    const created = await w.admin.browser.post("/v1/threads", { connectors_off: [id] });
    expect(created.status).toBe(422);

    await h.setSite(KAIJU_MCP_MODE_KEY, "off");
    expect(await kaijuRow(w.admin)).toBeUndefined();
  });
});

describe("conditional suspension on a team roster entry (review MEDIUM)", () => {
  async function proposed(w: KaijuWorld): Promise<string> {
    const created = await w.member.browser.post("/v1/agents", {
      scope: "personal",
      frontmatter: { name: "Roster Helper", description: "helps" },
      prompt: "You help.",
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.agent.id as string;
    // KOBE-1033: test apps have no Orbit evaluator, so sharing v1 needs an override, which the
    // direct publish records.
    const pub = await publishVersion(
      h.fx.db,
      { scope: "personal", ownerUserId: w.member.id },
      id,
      w.member.id,
    );
    expect(pub.status, JSON.stringify(pub.json)).toBe(201);
    const assigned = await w.member.browser.post(`/v1/agents/${id}/assignments`, {
      target: "team",
    });
    expect(assigned.status, JSON.stringify(assigned.json)).toBe(202);
    return id;
  }
  const entryState = async (team: string, id: string) =>
    (
      await h.fx.admin.query<{ state: string }>(
        `SELECT state FROM team_agent_roster WHERE team_id = $1 AND site_agent_id = $2`,
        [team, id],
      )
    ).rows[0]?.state;
  const suspendedHere = async (team: string, id: string) =>
    (
      await h.fx.admin.query(
        `SELECT 1 FROM team_agent_suspensions WHERE team_id = $1 AND agent_id = $2`,
        [team, id],
      )
    ).rows.length === 1;

  it("a proposed entry: the conditional call decides like the console, never suspends", async () => {
    const w = await h.world();
    const id = await proposed(w);
    const put = (q: string, state: string) =>
      w.admin.browser.put(`/v1/team/agent-roster/${id}${q}`, { state });
    // The console finds nothing running here to suspend for a proposal; neither does the tool.
    expect((await put("", "suspended")).json.code).toBe("roster_entry_not_found");
    expect((await put("?expectedSuspended=false", "suspended")).json.code).toBe(
      "roster_entry_not_found",
    );
    // A resume approved against "suspended" never approves the proposal.
    const resume = await put("?expectedSuspended=true", "active");
    expect(resume.status).toBe(409);
    expect(resume.json.code).toBe("changed_since_approval");
    expect(await entryState(w.team, id)).toBe("proposed");
    expect(await suspendedHere(w.team, id)).toBe(false);
  });

  it("an active entry: tool and console suspend the same thing (this team's suspension)", async () => {
    const w = await h.world();
    const id = await proposed(w);
    const put = (q: string, state: string) =>
      w.admin.browser.put(`/v1/team/agent-roster/${id}${q}`, { state });
    expect((await put("", "active")).status).toBe(200);
    expect(await entryState(w.team, id)).toBe("active");
    const tool = await put("?expectedSuspended=false", "suspended");
    expect(tool.status, JSON.stringify(tool.json)).toBe(200);
    expect(await suspendedHere(w.team, id)).toBe(true);
    expect(await entryState(w.team, id)).toBe("active");
    expect((await put("", "active")).status).toBe(200);
    expect(await suspendedHere(w.team, id)).toBe(false);
    expect((await put("", "suspended")).status).toBe(200);
    expect(await suspendedHere(w.team, id)).toBe(true);
    expect((await put("?expectedSuspended=false", "suspended")).status).toBe(409);
  });
});

describe("approved 'none yet' before-states under a concurrent insert (review LOW)", () => {
  /** Runs `call` while another transaction holds an uncommitted insert of the same row. */
  async function racing<T>(insert: string, args: unknown[], call: () => Promise<T>): Promise<T> {
    const other = new pg.Client({ connectionString: h.fx.database.adminUrl });
    await other.connect();
    try {
      await other.query("BEGIN");
      await other.query(insert, args);
      const pending = call();
      // The call's write queues behind the uncommitted insert's key.
      await waitForLockWaiters(other, { description: "the call to wait on the concurrent insert" });
      await other.query("COMMIT");
      return await pending;
    } finally {
      await other.end();
    }
  }

  it("enabling a model approved as not enabled: 409, the concurrent enable stays", async () => {
    const w = await h.world();
    const alias = `m-${randomUUID().slice(0, 6)}`;
    const provider = `p${randomUUID().slice(0, 6)}`;
    await h.fx.admin.query(
      `INSERT INTO model_providers (id, kind, name, base_url, created_by)
       VALUES ($1, 'openai_compatible', $1, 'https://vllm.example', $2)`,
      [provider, w.admin.id],
    );
    await h.fx.admin.query(
      `INSERT INTO model_catalog (alias, provider_id, model, created_by) VALUES ($1, $2, 'fake', $3)`,
      [alias, provider, w.admin.id],
    );
    const res = await racing(
      `INSERT INTO team_models (team_id, alias, is_default, thinking_max, enabled_by)
       VALUES ($1, $2, false, NULL, $3)`,
      [w.team, alias, w.admin.id],
      () =>
        w.admin.browser.put(`/v1/team/models/${alias}`, {
          enabled: true,
          thinking_max: null,
          expected: { enabled: false, is_default: false, thinking_max: null },
        }),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(409);
    expect(res.json.code).toBe("changed_since_approval");
    const { rows } = await h.fx.admin.query(
      `SELECT 1 FROM team_models WHERE team_id = $1 AND alias = $2`,
      [w.team, alias],
    );
    expect(rows).toHaveLength(1);
  });

  it("a member budget approved as none: 409, not a 500, when one is set meanwhile", async () => {
    const w = await h.world();
    const res = await racing(
      `INSERT INTO team_budgets (team_id, user_id, monthly_usd, updated_by) VALUES ($1, $2, 5, $3)`,
      [w.team, w.target.id, w.admin.id],
      () =>
        w.admin.browser.put(`/v1/team/budgets/members/${w.target.id}`, {
          monthly_usd: 50,
          expected: null,
        }),
    );
    expect(res.status, JSON.stringify(res.json)).toBe(409);
    expect(res.json.code).toBe("changed_since_approval");
  });
});

describe("settings written under the pre-rename keys by an old pod (KOBE-826 review L3)", () => {
  it("take effect over the new keys, and the next write here removes them", async () => {
    const w = await h.world();
    await makeSiteAdmin(w.admin);
    await h.setSite(KAIJU_MCP_MODE_KEY, "admin");
    await h.setSite("kaiju_mcp.writes_per_hour", "30");
    // An old pod switched the connector off and lowered the limit after the migration.
    await h.setSite("kobe_mcp.mode", "off");
    await h.setSite("kobe_mcp.writes_per_hour", "4");
    await h.fx.admin.query(
      `UPDATE teams SET settings = settings || '{"kaiju_mcp.admin": "read_write", "kobe_mcp.admin": "read"}' WHERE id = $1`,
      [w.team],
    );
    const seen = await w.admin.browser.get("/v1/site/settings");
    expect(seen.json).toMatchObject({ kaijuMcpMode: "off", kaijuWritesPerHour: 4 });
    expect((await w.admin.browser.get("/v1/team/connectors/kaiju")).json.kaiju).toMatchObject({
      mode: "off",
      level: "read",
    });
    // A change here writes the new key and drops the old one.
    expect((await w.admin.browser.put("/v1/site/settings", { kaijuMcpMode: "admin" })).status).toBe(
      200,
    );
    const set = await w.admin.browser.put("/v1/site/settings", { kaijuWritesPerHour: 9 });
    expect(set.json.kaijuWritesPerHour).toBe(9);
    const level = await w.admin.browser.put("/v1/team/connectors/kaiju", {
      level: "docs",
      expected_level: "read",
    });
    expect(level.status, JSON.stringify(level.json)).toBe(200);
    const { rows } = await h.fx.admin.query<{ key: string }>(
      `SELECT key FROM site_settings WHERE key LIKE 'kobe_mcp.%'`,
    );
    expect(rows).toEqual([]);
    const team = await h.fx.admin.query<{ settings: Record<string, unknown> }>(
      `SELECT settings FROM teams WHERE id = $1`,
      [w.team],
    );
    expect(team.rows[0]?.settings).toMatchObject({ "kaiju_mcp.admin": "docs" });
    expect(team.rows[0]?.settings).not.toHaveProperty("kobe_mcp.admin");
    await h.setSite("kaiju_mcp.writes_per_hour", null);
  });
});
