import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPERATION_LIMITS } from "../operation-limits.js";
import type { FakeSandbox } from "../testing/fake-sandbox.js";
import { fillLimit } from "../testing/operation-limits.js";
import {
  approvals,
  attach,
  BEFORE,
  browserFor,
  change,
  check,
  decide,
  deleting,
  eventually,
  filesOf,
  fx,
  mount,
  type Place,
  place,
  q,
  save,
  saving,
  setRole,
  setup,
  sha,
  started,
  teardown,
  upload,
  versions,
  waiting,
  type World,
  world,
} from "../testing/shared-files-world.js";

/**
 * KOBE-1212 (Shared Folders AP1 to AP3, AP5): saves of an agent that run without asking, by a
 * remembered approval for one folder or a Workspace's allow rule, over the wire with the server's own
 * policy engine.
 */
beforeAll(setup);
afterAll(teardown);

const SAVE = "save_shared_files";
const newFile = (w: World, folder: Place, path = "new.md") =>
  saving(w, { folder: mount(folder), files: [{ path, from: "drafts/plan.md" }] });

/** Allows the waiting card and remembers it; the rule's id. */
async function remember(w: World, scope = "forever"): Promise<string> {
  const approval = await waiting(w);
  const res = await w.as.post(`/v1/approvals/${approval.id}`, {
    decision: "allow",
    remember: { tool_glob: SAVE, scope },
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  const [rule] = await q<{ id: string }>(
    `SELECT id FROM tool_rules WHERE team_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [w.team, w.owner.id],
  );
  return rule?.id ?? "";
}

/** A remembered save of `w.folder`, used once by the card itself. */
async function remembered(sb: FakeSandbox, w: World, scope?: string): Promise<string> {
  const c = await save(sb, w);
  const id = await remember(w, scope);
  expect(await c.result()).toMatchObject({ ok: true });
  return id;
}

async function rule(w: World, body: Record<string, unknown>): Promise<string> {
  const res = await w.adminAs.post("/v1/team/policy/rules", { tool_glob: SAVE, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return (res.json as { rule: { id: string } }).rule.id;
}
const allow = (w: World, folder?: Place) =>
  rule(w, {
    effect: "allow",
    arg_pattern: folder ? { "/place/id": folder.id } : { "/place/kind": "folder" },
  });

const setRun = (w: World, set: string) =>
  fx.admin.query(`UPDATE runs SET ${set} WHERE id = $1`, [w.runId]);
const AUTO = "approval_mode = 'auto'";
const SCHEDULED = "trigger = 'schedule'";

async function asks(sb: FakeSandbox, w: World, input = saving(w)) {
  const c = await save(sb, w, input);
  await waiting(w);
  expect(c.now()).toBeUndefined();
  return c;
}

const lastCommit = async (w: World, id = w.folder.id) =>
  (
    await q<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'project.committed'
          AND target ->> 'projectId' = $2 ORDER BY seq DESC LIMIT 1`,
      [w.team, id],
    )
  )[0]?.target;

const own = async (w: World) => {
  const project = await place(w.as, { name: "Own" });
  await fx.admin.query(`UPDATE projects SET save_mode = 'direct' WHERE id = $1`, [project.id]);
  await fx.admin.query(`UPDATE threads SET project_id = $2 WHERE id = $1`, [
    w.threadId,
    project.id,
  ]);
  return project;
};

describe("a remembered save (ac-1, ac-2)", () => {
  it("covers the one folder on the card, and its next saves run without asking", async () => {
    const w = await world();
    const sb = await started(w);
    const c = await save(sb, w);
    const approval = await waiting(w);
    const options = await w.as.get(`/v1/approvals/${approval.id}/remember`);
    expect(options.json).toMatchObject({
      can_remember: true,
      exact: null,
      covers: { kind: "folder", id: w.folder.id, name: "Research" },
    });
    expect((options.json as { choices: { scope: string }[] }).choices.map((x) => x.scope)).toEqual(
      expect.arrayContaining(["thread", "today", "month", "forever"]),
    );
    const ruleId = await remember(w);
    expect(await c.result()).toMatchObject({ ok: true });
    // The card's own save counts as approved, not as a use of the rule it made.
    expect(await lastCommit(w)).toMatchObject({ approvalId: approval.id });
    expect(await lastCommit(w)).not.toHaveProperty("ruleId");
    const [stored] = await q<{ arg_pattern: unknown }>(
      `SELECT arg_pattern FROM tool_rules WHERE id = $1`,
      [ruleId],
    );
    expect(stored?.arg_pattern).toEqual({ "/place/id": w.folder.id });

    const next = await save(sb, w, newFile(w, w.folder));
    expect(await next.result()).toMatchObject({ ok: true, outcome: { seq: 4, files: 1 } });
    expect(await approvals(w.team)).toHaveLength(1);
    expect(await lastCommit(w)).toMatchObject({
      authorKind: "agent",
      runId: w.runId,
      ruleId,
      ruleScope: "user",
    });
    // Recorded once, like every other remembered approval.
    const used = await q<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'policy.rule.applied'`,
      [w.team],
    );
    expect(used.map((r) => r.target)).toEqual([
      expect.objectContaining({ ruleId, tool: SAVE, runId: w.runId }),
    ]);
  });

  it("covers no other folder, no project and no delete", async () => {
    const w = await world();
    const other = await place(w.adminAs, { name: "Finance", kind: "folder" });
    await attach(w.as, w.threadId, other.id);
    const project = await own(w);
    const sb = await started(w);
    await remembered(sb, w);
    for (const where of [other, project]) {
      const c = await asks(sb, w, newFile(w, where));
      await decide(w, await waiting(w), "deny");
      expect(await c.result()).toMatchObject({ ok: false });
    }
    await check(sb, w, "del", "delete_shared_files", deleting(w));
    const del = change(sb, w, "del", "delete_shared_files", deleting(w));
    await waiting(w);
    expect(del.now()).toBeUndefined();
  });

  it("covers the conversation's own project when that was on the card", async () => {
    const w = await world();
    const project = await own(w);
    const sb = await started(w);
    const c = await save(sb, w, newFile(w, project, "a.md"));
    await remember(w);
    expect(await c.result()).toMatchObject({ ok: true });
    const next = await save(sb, w, newFile(w, project, "b.md"));
    expect(await next.result()).toMatchObject({ ok: true });
    await asks(sb, w);
  });

  it("covers only the member who gave it", async () => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    const other = await fx.person("other");
    await fx.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'contributor')`,
      [w.team, other.id],
    );
    await fx.admin.query(`UPDATE tool_rules SET user_id = $2 WHERE team_id = $1`, [
      w.team,
      other.id,
    ]);
    await asks(sb, w, newFile(w, w.folder));
  });

  it("does not follow a folder's old name to another folder", async () => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    const { slug } = w.folder;
    const other = await place(w.adminAs, { name: "Finance", kind: "folder" });
    await attach(w.as, w.threadId, other.id);
    // No route changes a slug today, but a deleted folder's can be used again.
    for (const [id, to] of [
      [w.folder.id, "moved"],
      [other.id, slug],
    ]) {
      await fx.admin.query(`UPDATE projects SET slug = $2 WHERE id = $1`, [id, to]);
    }
    await asks(sb, w, newFile(w, { id: other.id, slug }));
    expect(await filesOf(w, other.id)).toEqual({});
    // The renamed folder is still the one the member named.
    const c = await save(sb, w, newFile(w, { id: w.folder.id, slug: "moved" }));
    expect(await c.result()).toMatchObject({ ok: true });
  });

  it("never covers a run that can't ask", async () => {
    for (const unattended of [AUTO, SCHEDULED]) {
      const w = await world();
      const sb = await started(w);
      await remembered(sb, w);
      await setRun(w, unattended);
      expect((await check(sb, w, "u1", SAVE, newFile(w, w.folder))).decision).toBe("deny");
      expect(await versions(w.folder.id)).toHaveLength(3);
    }
  });

  it("for this conversation holds in no other one", async () => {
    const w = await world();
    const sb = await started(w);
    const id = await remembered(sb, w, "thread");
    const [row] = await q<{ thread_id: string }>(`SELECT thread_id FROM tool_rules WHERE id = $1`, [
      id,
    ]);
    expect(row?.thread_id).toBe(w.threadId);
    const other = await fx.run(w.team, w.owner);
    await fx.admin.query(
      `UPDATE tool_rules SET thread_id = (SELECT thread_id FROM runs WHERE id = $2) WHERE id = $1`,
      [id, other],
    );
    await asks(sb, w, newFile(w, w.folder));
  });

  it("stops when it is revoked, also after the policy check allowed the call", async () => {
    const w = await world();
    const sb = await started(w);
    const id = await remembered(sb, w);
    const input = newFile(w, w.folder);
    expect((await check(sb, w, "r1", SAVE, input)).decision).toBe("allow");
    expect((await w.as.request("DELETE", `/v1/team/policy/my-rules/${id}`, undefined)).status).toBe(
      204,
    );
    const c = change(sb, w, "r1", SAVE, input);
    await waiting(w);
    expect(c.now()).toBeUndefined();
  });

  it("can't be made for the exact contents, or where the Workspace allows only exact actions", async () => {
    const w = await world();
    const sb = await started(w);
    await save(sb, w);
    const approval = await waiting(w);
    const exact = await w.as.post(`/v1/approvals/${approval.id}`, {
      decision: "allow",
      remember: { tool_glob: SAVE, scope: "forever", exact: true },
    });
    expect(exact.status).toBe(400);
    const limits = await w.adminAs.get("/v1/team/policy/remember-limits");
    const { effective } = limits.json as { effective: Record<string, unknown> };
    const put = await w.adminAs.request("PUT", "/v1/team/policy/remember-limits", {
      ...effective,
      exact_only: true,
    });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    const options = await w.as.get(`/v1/approvals/${approval.id}/remember`);
    expect(options.json).toMatchObject({ can_remember: false, choices: [] });
    const res = await w.as.post(`/v1/approvals/${approval.id}`, {
      decision: "allow",
      remember: { tool_glob: SAVE, scope: "forever" },
    });
    expect(res.status).toBe(403);
  });
});

describe("a Workspace's allow rule (ac-3, ac-4)", () => {
  it.each([
    ["the named folder", (w: World) => allow(w, w.folder)],
    ["all shared folders", (w: World) => allow(w)],
  ])("lets an Auto mode run save: %s", async (_name, make) => {
    const w = await world();
    const ruleId = await make(w);
    await setRun(w, AUTO);
    const sb = await started(w);
    const c = await save(sb, w);
    expect(await c.result()).toMatchObject({ ok: true, outcome: { seq: 3 } });
    expect(await approvals(w.team)).toEqual([]);
    expect(await lastCommit(w)).toMatchObject({ ruleId, ruleScope: "team", runId: w.runId });
    expect((await check(sb, w, "d", "delete_shared_files", deleting(w))).decision).toBe("deny");
  });

  it("for a named folder covers no other; for all folders no project", async () => {
    const w = await world();
    const other = await place(w.adminAs, { name: "Finance", kind: "folder" });
    await attach(w.as, w.threadId, other.id);
    const project = await own(w);
    await allow(w, w.folder);
    await setRun(w, AUTO);
    const sb = await started(w);
    expect((await check(sb, w, "a1", SAVE, newFile(w, other))).decision).toBe("deny");
    await allow(w);
    expect((await check(sb, w, "a2", SAVE, newFile(w, other))).decision).toBe("allow");
    expect((await check(sb, w, "a3", SAVE, newFile(w, project))).decision).toBe("deny");
    await allow(w, project);
    const c = await save(sb, w, newFile(w, project));
    expect(await c.result()).toMatchObject({ ok: true });
  });

  it("never lifts the question in a conversation that can ask", async () => {
    const w = await world();
    await allow(w);
    await asks(await started(w), w);
  });

  it.each([SCHEDULED, `${SCHEDULED}, ${AUTO}`])(
    "never lets a scheduled run save (%s)",
    async (set) => {
      const w = await world();
      await allow(w);
      await allow(w, w.folder);
      await setRun(w, set);
      const sb = await started(w);
      const denied = await check(sb, w, "s1", SAVE, saving(w));
      expect(denied.decision).toBe("deny");
      expect(await change(sb, w, "s1", SAVE, saving(w)).result()).toMatchObject({ ok: false });
      const skipped = await q<{ tool: string; reason: string }>(
        `SELECT tool, reason FROM run_skipped_actions WHERE team_id = $1 AND run_id = $2`,
        [w.team, w.runId],
      );
      expect(skipped).toEqual([{ tool: SAVE, reason: "scheduled_run_no_prompt" }]);
      expect(await filesOf(w)).toEqual(BEFORE);
    },
  );

  it("does not let a scheduled run save as an Auto mode run next to it", async () => {
    const w = await world();
    await allow(w);
    await setRun(w, AUTO);
    const sb = await started(w);
    // The sandbox names the Auto run; a schedule of the same member runs in it too.
    const scheduled = await fx.run(w.team, w.owner);
    await fx.admin.query(`UPDATE runs SET trigger = 'schedule', status = 'running' WHERE id = $1`, [
      scheduled,
    ]);
    await fx.admin.query(
      `INSERT INTO sandbox_run_leases
       SELECT (jsonb_populate_record(l, jsonb_build_object('run_id', $2::text))).*
         FROM sandbox_run_leases l WHERE run_id = $1`,
      [w.runId, scheduled],
    );
    expect((await check(sb, w, "n1", SAVE, saving(w))).decision).toBe("deny");
  });

  it("refuses a rule over the path, for everything, or for a folder that isn't there", async () => {
    const w = await world();
    for (const arg_pattern of [
      null,
      { "/folder": mount(w.folder) },
      { "/place/id": "*" },
      { "/place/kind": "*" },
      { "/place/kind": "folder", "/folder": "*" },
      { "/place/id": "5b1c0f52-8f6e-4a34-9d57-3a6e0c1f2b44" },
    ]) {
      const res = await w.adminAs.post("/v1/team/policy/rules", {
        effect: "allow",
        tool_glob: SAVE,
        arg_pattern,
      });
      expect(res.status, JSON.stringify(arg_pattern)).toBe(400);
    }
    // And a member can't make one at all.
    const res = await w.as.post("/v1/team/policy/rules", {
      effect: "allow",
      tool_glob: SAVE,
      arg_pattern: { "/place/kind": "folder" },
    });
    expect(res.status).toBe(403);
  });

  it("ignores rows in the database that name no folder by id", async () => {
    const w = await world();
    for (const pattern of [null, { "/folder": mount(w.folder) }, { "/place/id": "*" }]) {
      const json = pattern === null ? null : JSON.stringify(pattern);
      await fx.admin.query(
        `INSERT INTO tool_rules (team_id, scope, effect, tool_glob, arg_pattern, created_by)
         VALUES ($1, 'team', 'allow', $2, $3, $4)`,
        [w.team, SAVE, json, w.admin.id],
      );
      await fx.admin.query(
        `INSERT INTO tool_rules (team_id, scope, user_id, effect, tool_glob, arg_pattern, created_by, remember_scope)
         VALUES ($1, 'user', $4, 'allow', $2, $3, $4, 'forever')`,
        [w.team, SAVE, json, w.owner.id],
      );
    }
    const sb = await started(w);
    await asks(sb, w);
    await setRun(w, AUTO);
    expect((await check(sb, w, "z", SAVE, saving(w))).decision).toBe("deny");
  });
});

describe("what wins over both (ac-5)", () => {
  it("deny and ask rules, and Ask for every tool", async () => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    await allow(w);
    const input = newFile(w, w.folder);

    await setRun(w, "approval_mode = 'ask-all'");
    await asks(sb, w, input);
    const card = await waiting(w);
    expect((await w.as.get(`/v1/approvals/${card.id}/remember`)).json).toMatchObject({
      can_remember: false,
      choices: [],
    });
    const again = await w.as.post(`/v1/approvals/${card.id}`, {
      decision: "allow",
      remember: { tool_glob: SAVE, scope: "forever" },
    });
    expect(again.status).toBe(403);
    await decide(w, card, "deny");

    await setRun(w, "approval_mode = 'ask-on-write'");
    await rule(w, { effect: "ask" });
    await asks(sb, w, input);
    await decide(w, await waiting(w), "deny");
    await setRun(w, AUTO);
    expect((await check(sb, w, "e1", SAVE, input)).decision).toBe("deny");

    await rule(w, { effect: "deny", arg_pattern: { "/place/id": w.folder.id } });
    await setRun(w, "approval_mode = 'ask-on-write'");
    expect((await check(sb, w, "e2", SAVE, input)).decision).toBe("deny");
  });

  it("the Site's approval floor", async () => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    await allow(w);
    const floor = (value: string) =>
      fx.admin.query(
        `INSERT INTO site_settings (key, value) VALUES ('policy.approval_floor', $1)
           ON CONFLICT (key) DO UPDATE SET value = $1`,
        [value],
      );
    try {
      // Auto mode becomes a run that asks, and no allow rule answers for the member.
      await floor("ask-on-write");
      await setRun(w, AUTO);
      await fx.admin.query(`DELETE FROM tool_rules WHERE team_id = $1 AND scope = 'user'`, [
        w.team,
      ]);
      await asks(sb, w, newFile(w, w.folder));
    } finally {
      await fx.admin.query(`DELETE FROM site_settings WHERE key = 'policy.approval_floor'`);
    }
  });

  it.each(["save_shared_files", "delete_shared_files"])(
    "a deny rule added while the card of %s was open",
    async (tool) => {
      const w = await world();
      const sb = await started(w);
      const input = tool === SAVE ? saving(w) : deleting(w);
      await check(sb, w, "c1", tool, input);
      const c = change(sb, w, "c1", tool, input);
      const card = await waiting(w);
      await rule(w, { effect: "deny", tool_glob: tool });
      await decide(w, card, "allow");
      const res = await c.result();
      expect(res).toMatchObject({ ok: false, error: { code: "not_allowed" } });
      expect(JSON.stringify(res)).toContain("blocked by team policy");
      expect(await filesOf(w)).toEqual(BEFORE);
      const denied = await q(
        `SELECT 1 FROM run_events WHERE run_id = $1 AND type = 'policy.denied'`,
        [w.runId],
      );
      expect(denied).toHaveLength(1);
    },
  );
});

describe("a save without asking is checked like any other", () => {
  it("counts towards the agents' limit", async () => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    await fillLimit(fx.admin, OPERATION_LIMITS.agentSharedFiles, w.owner.id);
    const c = await save(sb, w, newFile(w, w.folder));
    expect(await c.result()).toMatchObject({ ok: false, error: { code: "rate_limited" } });
  });

  it.each([
    [
      "detached",
      (w: World) => w.as.request("DELETE", `/v1/threads/${w.threadId}/folders/${w.folder.id}`),
    ],
    ["archived", (w: World) => w.adminAs.patch(`/v1/projects/${w.folder.id}`, { archived: true })],
    ["closed to the member", (w: World) => setRole(w.team, w.owner.id, "member")],
  ])("refuses a folder that is %s", async (_name, meanwhile) => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    await meanwhile(w);
    const c = await save(sb, w, newFile(w, w.folder));
    await eventually(async () => c.now() !== undefined);
    expect(c.now()).toMatchObject({ ok: false });
    expect(await versions(w.folder.id)).toHaveLength(3);
  });

  it("refuses a file that is not the version the agent read", async () => {
    const w = await world();
    const sb = await started(w);
    await remembered(sb, w);
    const c = await save(sb, w, saving(w)); // plan.md is P2 by now
    expect(await c.result()).toMatchObject({ ok: true, outcome: { status: "unchanged" } });
    await upload(w.as, "drafts", "other.md", "P3");
    const stale = await save(
      sb,
      w,
      saving(w, {
        files: [{ path: "plan.md", from: "drafts/other.md", base_sha256: sha("P1") }],
      }),
    );
    expect(await stale.result()).toMatchObject({ ok: false, error: { code: "changed" } });
  });
});

describe("the lists say which folder (KOBE-1212)", () => {
  it("names it, and what became of it", async () => {
    const w = await world();
    const sb = await started(w);
    const userRule = await remembered(sb, w);
    const named = await allow(w, w.folder);
    const all = await allow(w);
    const lists = async () => {
      const team = (await w.adminAs.get("/v1/team/policy/rules")).json as {
        rules: { id: string; covers?: unknown }[];
      };
      const members = (await w.adminAs.get("/v1/team/policy/member-rules")).json as {
        rules: { id: string; covers?: unknown; applies: boolean; ended_reason: string | null }[];
      };
      const mine = (await w.as.get("/v1/team/policy/my-rules")).json as typeof members;
      const across = (await browserFor(w.owner, w.team).get("/v1/me/approvals/remembered"))
        .json as typeof members;
      const find = <T extends { id: string }>(rules: T[], id: string) =>
        rules.find((r) => r.id === id);
      return {
        named: find(team.rules, named)?.covers,
        all: find(team.rules, all)?.covers,
        member: find(members.rules, userRule),
        mine: find(mine.rules, userRule),
        across: find(across.rules, userRule),
      };
    };
    const folder = {
      what: "place",
      id: w.folder.id,
      kind: "folder",
      name: "Research",
      archived: false,
    };
    const now = await lists();
    expect(now.named).toEqual(folder);
    expect(now.all).toEqual({ what: "all_folders" });
    for (const r of [now.member, now.mine, now.across]) {
      expect(r).toMatchObject({ covers: folder, applies: true });
    }
    await w.adminAs.patch(`/v1/projects/${w.folder.id}`, { name: "Studies", archived: true });
    const later = await lists();
    expect(later.named).toEqual({ ...folder, name: "Studies", archived: true });
    expect(later.mine).toMatchObject({ covers: { name: "Studies", archived: true } });

    await fx.admin.query(
      `UPDATE tool_rules SET arg_pattern = $2 WHERE team_id = $1 AND arg_pattern ? '/place/id'`,
      [w.team, JSON.stringify({ "/place/id": "5b1c0f52-8f6e-4a34-9d57-3a6e0c1f2b44" })],
    );
    const gone = await lists();
    expect(gone.named).toMatchObject({ what: "deleted" });
    expect(gone.mine).toMatchObject({
      covers: { what: "deleted" },
      applies: false,
      ended_reason: "The folder or project it covered was deleted.",
    });
  });
});
