import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventStreamFixture, type Person } from "../testing/event-stream-fixture.js";
import { logger } from "../logger.js";
import {
  ServerCallError,
  type ServerCallClient,
  type ServerCallInput,
} from "../models/gateway-client.js";
import { dueWorkspaces, runSmartStartersPass } from "./job.js";
import { createSmartStarters, TEAM_SMART_STARTERS_RUN_AT } from "./refresh.js";

/**
 * The Smart Starters refresh (KOBE-894, spec docs/specs/smart-starters.md SS1, SS3, SSD1-SSD6):
 * topics only from counted conversations of >= 3 distinct opted-in members (ac-1), no member
 * wording, name or identifier ever stored (ac-2), resource popularity from projects, the
 * thread-file map and connector tool calls (ac-3), failures leave the previous rows and admin
 * curation survives refreshes (ac-4), and the nightly job's due list.
 */
const fx = new EventStreamFixture();
let admin: Person;
let people: Person[];

beforeAll(async () => {
  await fx.setup([{}]);
  admin = await fx.person("ada");
  people = [];
  for (const name of ["Priya Raman", "Bo Lindqvist", "Chen Wu", "Dana Opted"]) {
    const p = await fx.person(name.split(" ")[0]?.toLowerCase() ?? "x");
    await fx.admin.query(`UPDATE users SET name = $1 WHERE id = $2`, [name, p.id]);
    people.push(p);
  }
});
afterAll(() => fx.teardown());

const hex = () => randomBytes(3).toString("hex");
const q = <T extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  values: unknown[] = [],
) => fx.admin.query<T>(text, values);

/** A Workspace with the admin and four members, Smart Starters on, a default model. */
async function workspace(): Promise<string> {
  const teamId = await fx.team(`ss-${hex()}`, admin, people);
  await q(
    `UPDATE teams SET settings = settings || '{"smart_starters_enabled": true}'::jsonb WHERE id = $1`,
    [teamId],
  );
  await q(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('openai', 'openai', 'openai', 'v2.test.sealed-provider-key', $1) ON CONFLICT (id) DO NOTHING`,
    [admin.id],
  );
  await q(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by)
     VALUES ('fast', 'openai', 'fast-fake', $1) ON CONFLICT (alias) DO NOTHING`,
    [admin.id],
  );
  await q(
    `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, 'fast', true, $2)`,
    [teamId, admin.id],
  );
  return teamId;
}

interface ThreadSeed {
  readonly owner: Person;
  readonly title: string;
  readonly deleted?: boolean;
  readonly fork?: boolean;
  readonly trigger?: "user" | "schedule";
  readonly projectId?: string;
  readonly ageDays?: number;
}

/** A conversation with one completed run; returns the thread and run ids. */
async function thread(teamId: string, s: ThreadSeed): Promise<{ threadId: string; runId: string }> {
  const age = s.ageDays ?? 1;
  const { rows } = await q<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title, project_id, deleted_at, forked_at_entry_id,
                          created_at, last_activity_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END, CASE WHEN $6 THEN 'e1' END,
             now() - make_interval(days => $7), now() - make_interval(days => $7))
     RETURNING id`,
    [teamId, s.owner.id, s.title, s.projectId ?? null, s.deleted === true, s.fork === true, age],
  );
  const threadId = rows[0]?.id ?? "";
  const run = await q<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, ended_at, created_at)
     VALUES ($1, $2, $3, 'completed', now(), now(), now() - make_interval(days => $4)) RETURNING id`,
    [teamId, threadId, s.trigger ?? "user", age],
  );
  return { threadId, runId: run.rows[0]?.id ?? "" };
}

const member = (i: number) => () => people[i] as Person;
const priya = member(0);
const bo = member(1);
const chen = member(2);
const dana = member(3);

async function optOut(teamId: string, p: Person): Promise<void> {
  await q(`INSERT INTO smart_starter_opt_outs (team_id, user_id) VALUES ($1, $2)`, [teamId, p.id]);
}

/** A fake gateway client: answers `reply` (or throws) and keeps what it was sent. */
function fakeClient(
  reply: string | (() => never),
): ServerCallClient & { calls: ServerCallInput[] } {
  const calls: ServerCallInput[] = [];
  return {
    calls,
    complete(input) {
      calls.push(input);
      return Promise.resolve(typeof reply === "string" ? reply : reply());
    },
  };
}

const replyOf = (...starters: { topic: number; label: string; prompt: string }[]) =>
  JSON.stringify({ starters });

const starters = async (teamId: string) =>
  (
    await q<{
      label: string;
      prompt: string;
      origin: string;
      member_count: number | null;
      pinned: boolean;
      hidden: boolean;
    }>(
      `SELECT label, prompt, origin, member_count, pinned, hidden_at IS NOT NULL AS hidden
         FROM smart_starters WHERE team_id = $1 ORDER BY origin, label`,
      [teamId],
    )
  ).rows;

// No lease between a test's own refreshes (the lease has its own test).
const refresher = (client: ServerCallClient | undefined, leaseMs = 0) =>
  createSmartStarters({ db: fx.db, client, log: logger, nonce: () => "n0nce", leaseMs });

/** The sales topic: three members, with names, numbers and a customer in their titles. */
async function salesTopic(teamId: string): Promise<void> {
  await thread(teamId, { owner: priya(), title: "Weekly sales summary for the Northwind account" });
  await thread(teamId, { owner: bo(), title: "Summarize weekly sales for Q4 2026" });
  await thread(teamId, { owner: chen(), title: "weekly sales summary by region for Priya" });
}

describe("Smart Starters refresh: topics (KOBE-894 ac-1)", () => {
  it("rewords only topics three distinct counted members asked about", async () => {
    const teamId = await workspace();
    await optOut(teamId, dana());
    await salesTopic(teamId);
    // Lakehouse charts: two counted members and an opted-out one.
    await thread(teamId, { owner: priya(), title: "Chart the lakehouse orders table" });
    await thread(teamId, { owner: bo(), title: "lakehouse orders table chart" });
    await thread(teamId, { owner: dana(), title: "Lakehouse orders table chart please" });
    // Plan reviews: two members, the third's conversation is in Trash, a copy or a schedule's.
    await thread(teamId, { owner: priya(), title: "Review the launch plan draft" });
    await thread(teamId, { owner: bo(), title: "launch plan draft review" });
    await thread(teamId, { owner: chen(), title: "Review launch plan draft", deleted: true });
    await thread(teamId, { owner: admin, title: "Review launch plan draft", fork: true });
    await thread(teamId, {
      owner: dana(),
      title: "Review the launch plan draft",
      trigger: "schedule",
    });
    // Old conversations fall outside the window.
    for (const p of [priya(), bo(), chen()]) {
      await thread(teamId, { owner: p, title: "Quarterly board deck outline", ageDays: 40 });
    }

    const client = fakeClient(
      replyOf({
        topic: 1,
        label: "Sales overview",
        prompt: "Summarise recent sales for the week.",
      }),
    );
    const out = await refresher(client).refresh(teamId, { trigger: "nightly" });
    expect(out).toEqual({
      ok: true,
      topics: 1,
      starters: 1,
      dropped: 0,
      hidden: 0,
      removed: 0,
      resources: 0,
    });
    expect(client.calls).toHaveLength(1);
    const call = client.calls[0];
    expect(call).toMatchObject({ purpose: "smart_starters", teamId, userId: admin.id });
    expect(call?.model).toContain("fast-fake");
    expect(call?.runId).toBeUndefined();
    expect(call?.threadId).toBeUndefined();
    const sent = call?.messages.map((m) => m.content).join("\n") ?? "";
    expect(sent).toContain("Topic 1:");
    expect(sent).not.toContain("Topic 2:");
    // Nothing of the conversations that do not count reaches the model.
    for (const word of ["lakehouse", "launch", "board"])
      expect(sent.toLowerCase()).not.toContain(word);

    expect(await starters(teamId)).toEqual([
      {
        label: "Sales overview",
        prompt: "Summarise recent sales for the week.",
        origin: "generated",
        member_count: 3,
        pinned: false,
        hidden: false,
      },
    ]);
    const audit = await q<{ target: unknown; actor_kind: string }>(
      `SELECT target, actor_kind FROM audit_log
        WHERE action = 'team.smart_starters_refreshed' AND team_id = $1`,
      [teamId],
    );
    expect(audit.rows).toEqual([
      {
        actor_kind: "system",
        target: {
          trigger: "nightly",
          topics: 1,
          starters: 1,
          dropped: 0,
          hidden: 0,
          removed: 0,
          resources: 0,
        },
      },
    ]);
  });

  it("makes no call and removes old starters when no topic has three members", async () => {
    const teamId = await workspace();
    await q(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
       VALUES ($1, 'generated', 'Old', 'Old prompt', 3, now())`,
      [teamId],
    );
    await thread(teamId, { owner: priya(), title: "Weekly sales summary" });
    await thread(teamId, { owner: bo(), title: "weekly sales summary" });
    const client = fakeClient(replyOf());
    const out = await refresher(client).refresh(teamId, { trigger: "nightly" });
    expect(out).toMatchObject({ ok: true, topics: 0, starters: 0, removed: 1 });
    expect(client.calls).toEqual([]);
    expect(await starters(teamId)).toEqual([]);
  });
});

describe("Smart Starters refresh: privacy (KOBE-894 ac-2)", () => {
  it("drops every starter that copies member wording, a name, a customer or a number", async () => {
    const teamId = await workspace();
    await salesTopic(teamId);
    await thread(teamId, {
      owner: priya(),
      title: "Draft an email to the Contoso procurement team",
    });
    await thread(teamId, { owner: bo(), title: "draft email for procurement team" });
    await thread(teamId, { owner: chen(), title: "Procurement team email draft" });
    await thread(teamId, { owner: priya(), title: "Explain the onboarding checklist steps" });
    await thread(teamId, { owner: bo(), title: "onboarding checklist steps explained" });
    await thread(teamId, { owner: chen(), title: "Onboarding checklist steps" });
    const leaks = [
      { label: "Weekly sales summary", prompt: "Give me the weekly sales summary by region." },
      { label: "Email procurement", prompt: "Draft an email to the Contoso buyers." },
      { label: "Checklist help", prompt: "Explain the steps of a checklist to Priya." },
    ];
    const client = fakeClient(replyOf(...leaks.map((l, i) => ({ topic: i + 1, ...l }))));
    const out = await refresher(client).refresh(teamId, { trigger: "nightly" });
    expect(out).toMatchObject({ ok: true, topics: 3, starters: 0, dropped: 3 });
    expect(await starters(teamId)).toEqual([]);

    // Numbers, identifiers and links are refused too; a reworded starter passes.
    const second = fakeClient(
      replyOf(
        { topic: 1, label: "Sales for Q4", prompt: "Summarise sales for the fourth quarter." },
        { topic: 2, label: "Email a team", prompt: "Write to procurement_team@ about an order." },
        {
          topic: 3,
          label: "Describe a process",
          prompt: "Walk me through a process step by step.",
        },
      ),
    );
    const again = await refresher(second).refresh(teamId, { trigger: "nightly" });
    expect(again).toMatchObject({ ok: true, starters: 1, dropped: 2 });
    const rows = await starters(teamId);
    expect(rows.map((r) => r.label)).toEqual(["Describe a process"]);
    // No stored text shares four words in a row with any title the refresh read.
    const titles = await q<{ title: string }>(`SELECT title FROM threads WHERE team_id = $1`, [
      teamId,
    ]);
    const words = (t: string) =>
      t
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
    const grams = new Set(
      titles.rows.flatMap((r) => {
        const w = words(r.title);
        return w.slice(0, Math.max(0, w.length - 3)).map((_, i) => w.slice(i, i + 4).join(" "));
      }),
    );
    for (const r of rows) {
      const w = words(`${r.label} ${r.prompt}`);
      for (let i = 0; i + 4 <= w.length; i += 1) {
        expect(grams.has(w.slice(i, i + 4).join(" "))).toBe(false);
      }
      expect(r.prompt).not.toMatch(/priya|raman|lindqvist|chen|northwind|contoso|\d/iu);
    }
  });
});

describe("Smart Starters refresh: resources (KOBE-894 ac-3)", () => {
  it("counts projects, project files and connector tools three members used", async () => {
    const teamId = await workspace();
    const project = await q<{ id: string }>(
      `INSERT INTO projects (team_id, slug, name, created_by) VALUES ($1, $2, 'Plan', $3) RETURNING id`,
      [teamId, `p-${hex()}`, admin.id],
    );
    const projectId = project.rows[0]?.id ?? "";
    const connector = `crm-${hex()}`;
    const piName = (t: string) => `mcp__${connector.replace("-", "_")}__${t}`;
    const snapshot = ["search_accounts", "delete_account"].map((name) => ({
      name,
      pi_name: piName(name),
    }));
    const c = await q<{ id: string }>(
      `INSERT INTO connectors (name, url, tools_snapshot)
       VALUES ($1, 'https://crm.example.test/mcp', $2) RETURNING id`,
      [connector, JSON.stringify(snapshot)],
    );
    const connectorId = c.rows[0]?.id ?? "";
    await q(`INSERT INTO team_connectors (team_id, connector_id, enabled_by) VALUES ($1, $2, $3)`, [
      teamId,
      connectorId,
      admin.id,
    ]);
    const tool = piName("search_accounts");
    const owners = [priya(), bo(), chen()];
    for (const [i, owner] of owners.entries()) {
      const { threadId, runId } = await thread(teamId, {
        owner,
        title: `Something different ${["alpha", "beta", "gamma"][i]}`,
        projectId,
      });
      await q(
        `INSERT INTO thread_file_links (team_id, thread_id, project_id, path, access)
         VALUES ($1, $2, $3, 'docs/plan.md', 'read')`,
        [teamId, threadId, projectId],
      );
      // Two members also used another tool: not enough for a row of its own. A tool name no
      // admin pinned (a sandbox can report any name) never counts, whoever used it.
      const tools = [tool, piName("not_pinned"), ...(i < 2 ? [piName("delete_account")] : [])];
      for (const name of tools) {
        await q(
          `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.result', $3)`,
          [
            teamId,
            runId,
            JSON.stringify({
              tool_call_id: "t1",
              tool: name,
              is_error: false,
              preview: "",
              truncated: false,
            }),
          ],
        );
      }
    }
    // An opted-out member's use never counts.
    await optOut(teamId, dana());
    const out = await refresher(fakeClient(replyOf())).refresh(teamId, { trigger: "nightly" });
    expect(out).toMatchObject({ ok: true, resources: 4 });
    const rows = await q(
      `SELECT kind, project_id, path, connector_id, item, use_count, member_count
         FROM smart_starter_resources WHERE team_id = $1 ORDER BY kind, item NULLS FIRST, path`,
      [teamId],
    );
    expect(rows.rows).toEqual([
      {
        kind: "connector",
        project_id: null,
        path: null,
        connector_id: connectorId,
        item: null,
        use_count: 3,
        member_count: 3,
      },
      {
        kind: "connector",
        project_id: null,
        path: null,
        connector_id: connectorId,
        item: "search_accounts",
        use_count: 3,
        member_count: 3,
      },
      {
        kind: "project",
        project_id: projectId,
        path: null,
        connector_id: null,
        item: null,
        use_count: 3,
        member_count: 3,
      },
      {
        kind: "project_file",
        project_id: projectId,
        path: "docs/plan.md",
        connector_id: null,
        item: null,
        use_count: 3,
        member_count: 3,
      },
    ]);
  });
});

describe("Smart Starters refresh: failures and curation (KOBE-894 ac-4)", () => {
  async function seeded(): Promise<string> {
    const teamId = await workspace();
    await salesTopic(teamId);
    await q(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
       VALUES ($1, 'generated', 'Previous', 'A previous starter.', 3, now() - interval '1 day')`,
      [teamId],
    );
    return teamId;
  }

  it("keeps the previous starters when the call fails or the reply is unreadable", async () => {
    const teamId = await seeded();
    const before = await starters(teamId);
    const failing = fakeClient(() => {
      throw new ServerCallError("budget_soft_limit", 402, { model: "m" });
    });
    expect(await refresher(failing).refresh(teamId, { trigger: "nightly" })).toEqual({
      ok: false,
      reason: "call_failed",
      detail: "budget_soft_limit",
    });
    expect(await refresher(fakeClient("sorry")).refresh(teamId, { trigger: "nightly" })).toEqual({
      ok: false,
      reason: "unreadable_reply",
    });
    expect(await refresher(undefined).refresh(teamId, { trigger: "nightly" })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await starters(teamId)).toEqual(before);
  });

  it("skips the call while the Workspace's budget line is at 80 % (SSD2)", async () => {
    const teamId = await seeded();
    await q(`INSERT INTO team_budgets (team_id, daily_tokens, updated_by) VALUES ($1, 1000, $2)`, [
      teamId,
      admin.id,
    ]);
    await q(
      `INSERT INTO run_usage (team_id, user_id, kind, route, model, status, input_tokens,
                              output_tokens, usage_source, duration_ms)
       VALUES ($1, $2, 'smart_starters', 'openai', 'openai/fast-fake', 200, 900, 0, 'reported', 1)`,
      [teamId, admin.id],
    );
    const client = fakeClient(replyOf());
    expect(await refresher(client).refresh(teamId, { trigger: "nightly" })).toEqual({
      ok: false,
      reason: "budget",
    });
    expect(client.calls).toEqual([]);
    expect((await starters(teamId)).map((s) => s.label)).toEqual(["Previous"]);
  });

  it("bills the Workspace, never the carrying admin: their own budget neither blocks nor pays (SSD2)", async () => {
    const teamId = await seeded();
    // The admin's own member budget is used up.
    await q(
      `INSERT INTO team_budgets (team_id, user_id, daily_tokens, updated_by) VALUES ($1, $2, 100, $2)`,
      [teamId, admin.id],
    );
    await q(
      `INSERT INTO run_usage (team_id, user_id, kind, route, model, status, input_tokens,
                              output_tokens, usage_source, duration_ms)
       VALUES ($1, $2, 'skill_manifest', 'openai', 'openai/fast-fake', 200, 900, 0, 'reported', 1)`,
      [teamId, admin.id],
    );
    const client = fakeClient(
      replyOf({
        topic: 1,
        label: "Sales overview",
        prompt: "Summarise recent sales for the week.",
      }),
    );
    expect(await refresher(client).refresh(teamId, { trigger: "nightly" })).toMatchObject({
      ok: true,
      starters: 1,
    });
    expect(client.calls[0]?.userId).toBe(admin.id);
    // The gateway's usage row of this call lands on the Workspace's spend row, not the admin's.
    await q(
      `INSERT INTO run_usage (team_id, user_id, kind, route, model, status, input_tokens,
                              output_tokens, usage_source, duration_ms)
       VALUES ($1, $2, 'smart_starters', 'openai', 'openai/fast-fake', 200, 500, 0, 'reported', 1)`,
      [teamId, admin.id],
    );
    const spend = await q<{ user_id: string; tokens: string }>(
      `SELECT user_id, tokens FROM model_spend_daily WHERE team_id = $1 ORDER BY tokens`,
      [teamId],
    );
    expect(spend.rows).toEqual([
      { user_id: "00000000-0000-0000-0000-000000000000", tokens: "500" },
      { user_id: admin.id, tokens: "900" },
    ]);
  });

  it("refuses a second refresh of the same Workspace while one is leased, on any replica", async () => {
    const teamId = await seeded();
    const first = refresher(fakeClient(replyOf()), 60_000);
    const second = refresher(fakeClient(replyOf()), 60_000);
    expect(await first.refresh(teamId, { trigger: "nightly" })).toMatchObject({
      ok: true,
    });
    expect(await second.refresh(teamId, { trigger: "nightly" })).toEqual({
      ok: false,
      reason: "busy",
    });
  });

  it("keeps an admin's hide and pin across refreshes, and the admin's own starters", async () => {
    const teamId = await workspace();
    await salesTopic(teamId);
    await q(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at,
                                   hidden_at, hidden_by)
       VALUES ($1, 'generated', 'Recent sales summary', 'Summarise recent sales for the week please.', 3,
               now() - interval '1 day', now(), $2)`,
      [teamId, admin.id],
    );
    await q(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at, pinned)
       VALUES ($1, 'generated', 'Pinned wording', 'Pinned prompt wording.', 3, now() - interval '1 day', true),
              ($1, 'generated', 'Gone', 'A starter no longer produced.', 3, now() - interval '1 day', false)`,
      [teamId],
    );
    await q(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, pinned, created_by)
       VALUES ($1, 'admin', 'Admin own', 'The admin wrote this.', true, $2)`,
      [teamId, admin.id],
    );
    const client = fakeClient(
      replyOf({
        topic: 1,
        label: "Sales overview",
        prompt: "Summarise recent sales for the week.",
      }),
    );
    const out = await refresher(client).refresh(teamId, { trigger: "nightly" });
    expect(out).toMatchObject({ ok: true, starters: 1, hidden: 1, removed: 1 });
    expect(await starters(teamId)).toEqual([
      {
        label: "Admin own",
        prompt: "The admin wrote this.",
        origin: "admin",
        member_count: null,
        pinned: true,
        hidden: false,
      },
      {
        label: "Pinned wording",
        prompt: "Pinned prompt wording.",
        origin: "generated",
        member_count: 3,
        pinned: true,
        hidden: false,
      },
      {
        label: "Sales overview",
        prompt: "Summarise recent sales for the week.",
        origin: "generated",
        member_count: 3,
        pinned: false,
        hidden: true,
      },
    ]);
    const fresh = await q<{ fresh: boolean }>(
      `SELECT generated_at > now() - interval '1 minute' AS fresh FROM smart_starters
        WHERE team_id = $1 AND hidden_at IS NOT NULL`,
      [teamId],
    );
    expect(fresh.rows).toEqual([{ fresh: true }]);
  });

  it("does nothing while the Workspace switch is off or the Site forbids the feature", async () => {
    const teamId = await seeded();
    await q(
      `UPDATE teams SET settings = settings || '{"smart_starters_enabled": false}'::jsonb WHERE id = $1`,
      [teamId],
    );
    const client = fakeClient(replyOf());
    expect(await refresher(client).refresh(teamId, { trigger: "nightly" })).toEqual({
      ok: false,
      reason: "inactive",
    });
    await q(
      `UPDATE teams SET settings = settings || '{"smart_starters_enabled": true}'::jsonb WHERE id = $1`,
      [teamId],
    );
    await q(
      `INSERT INTO site_settings (key, value) VALUES ('smart_starters.allowed', 'false')
       ON CONFLICT (key) DO UPDATE SET value = 'false'`,
    );
    try {
      expect(await refresher(client).refresh(teamId, { trigger: "nightly" })).toEqual({
        ok: false,
        reason: "inactive",
      });
      expect(await dueWorkspaces(fx.db, new Date())).toEqual([]);
    } finally {
      await q(`DELETE FROM site_settings WHERE key = 'smart_starters.allowed'`);
    }
    expect(client.calls).toEqual([]);
  });
});

describe("Smart Starters nightly job (KOBE-894 SSD1)", () => {
  it("refreshes Workspaces with the feature on once a day", async () => {
    const on = await workspace();
    const off = await fx.team(`ss-${hex()}`, admin, []);
    const now = new Date();
    const due = await dueWorkspaces(fx.db, now);
    expect(due).toContain(on);
    expect(due).not.toContain(off);

    const client = fakeClient(replyOf());
    const pass = await runSmartStartersPass(fx.db, refresher(client), logger, now);
    expect(pass.refreshed).toBeGreaterThanOrEqual(1);
    const runAt = await q<{ at: string }>(
      `SELECT settings ->> '${TEAM_SMART_STARTERS_RUN_AT}' AS at FROM teams WHERE id = $1`,
      [on],
    );
    expect(runAt.rows[0]?.at).toBeTruthy();
    expect(await dueWorkspaces(fx.db, new Date(now.getTime() + 3_600_000))).not.toContain(on);
    expect(await dueWorkspaces(fx.db, new Date(now.getTime() + 21 * 3_600_000))).toContain(on);
  });
});
