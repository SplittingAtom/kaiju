import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQuestion } from "../agent-questions/service.js";
import { RawBody } from "../testing/browser.js";
import { registerConnector } from "../testing/mcp-fixtures.js";
import { reviewChanges } from "../testing/save-mode.js";
import {
  appRoutes,
  approvals,
  asAgent,
  decide,
  eventually,
  fx,
  memberSaves,
  place,
  q,
  save,
  saving,
  setup,
  sha,
  started,
  teardown,
  versions,
  waiting,
  world,
  type World,
} from "../testing/shared-files-world.js";
import { DELEGATED_WRITES_ALLOWED } from "./delegated-writes.js";

/**
 * KOBE-1214 (Shared Folders SE4): an agent acting for its member through a delegated session changes
 * nothing but through the routes of the Kaiju tools (`DELEGATED_WRITES_ALLOWED`): not their
 * approvals, the rules, its own questions, their runs, files, memory or anything else.
 */
beforeAll(setup);
afterAll(teardown);

const REFUSED = [403, "member_session_required"];
const agentOf = (w: World) => ({ team: w.team, userId: w.owner.id, runId: w.runId });
/** An agent of the Workspace admin: what the route allows a person, it refuses this agent. */
const agentOfAdmin = async (w: World) => ({
  team: w.team,
  userId: w.admin.id,
  runId: await fx.run(w.team, w.admin),
});
const answer = (r: { status: number; json: any }) => [r.status, r.json?.code];
const rules = (w: World) =>
  q<{ id: string; effect: string }>(
    `SELECT id, effect FROM tool_rules WHERE team_id = $1 ORDER BY created_at`,
    [w.team],
  );

describe("an agent and its own approvals", () => {
  const REMEMBER = { tool_glob: "save_shared_files", scope: "forever" };

  it.each([
    ["approve", { decision: "allow" }],
    ["approve and remember", { decision: "allow", remember: REMEMBER }],
    ["deny", { decision: "deny" }],
  ])("can't %s its own card; its member can", async (_what, body) => {
    const w = await world();
    const sb = await started(w);
    const call = await save(sb, w);
    const card = await waiting(w);
    const before = await versions(w.folder.id);
    expect(answer(await asAgent(agentOf(w), "POST", `/v1/approvals/${card.id}`, body))).toEqual(
      REFUSED,
    );
    expect((await approvals(w.team))[0]?.status).toBe("pending");
    expect(await rules(w)).toEqual([]);
    expect(call.now()).toBeUndefined();
    expect(await versions(w.folder.id)).toEqual(before);
    await decide(w, card, "allow");
    expect(await call.result()).toMatchObject({ ok: true });
  });

  it("can't approve all that wait", async () => {
    const w = await world();
    const sb = await started(w);
    await save(sb, w);
    await save(sb, w, saving(w, { files: [{ path: "new.md", from: "drafts/plan.md" }] }));
    const cards = await eventually(async () => {
      const found = await approvals(w.team);
      return found.length === 2 && found;
    });
    const body = { run_id: w.runId, approval_ids: cards.map((c) => c.id) };
    const url = "/v1/approvals/approve-all";
    expect(answer(await asAgent(agentOf(w), "POST", url, body))).toEqual(REFUSED);
    expect((await approvals(w.team)).map((c) => c.status)).toEqual(["pending", "pending"]);
    // The member gets the route's own answer: saves for everyone are decided one by one.
    expect(answer(await w.as.post(url, body))).toEqual([403, "approve_all_not_allowed"]);
  });

  it("can't withdraw a remembered approval of its member", async () => {
    const w = await world();
    const sb = await started(w);
    const call = await save(sb, w);
    const card = await waiting(w);
    const body = { decision: "allow", remember: REMEMBER };
    expect((await w.as.post(`/v1/approvals/${card.id}`, body)).status).toBe(200);
    await call.result();
    const before = await rules(w);
    expect(before).toHaveLength(1);
    const id = before[0]?.id;
    for (const [method, path] of [
      ["DELETE", `/v1/team/policy/my-rules/${id}`],
      ["DELETE", `/v1/me/approvals/remembered/${id}`],
      ["POST", "/v1/me/approvals/remembered/revoke"],
    ] as const) {
      expect(answer(await asAgent(agentOf(w), method, path)), path).toEqual(REFUSED);
    }
    expect(await rules(w)).toEqual(before);
  });
});

describe("an agent and the rules", () => {
  const rule = (effect: string) => ({
    tool_glob: "save_shared_files",
    effect,
    arg_pattern: { "/place/kind": "folder" },
  });

  it("can't add a rule for a Workspace admin, who can", async () => {
    const w = await world();
    const agent = await agentOfAdmin(w);
    expect(answer(await asAgent(agent, "POST", "/v1/team/policy/rules", rule("allow")))).toEqual(
      REFUSED,
    );
    expect(await rules(w)).toEqual([]);
    expect((await w.adminAs.post("/v1/team/policy/rules", rule("allow"))).status).toBe(201);
  });

  it("can't change or delete one, nor any other setting of the policy", async () => {
    const w = await world();
    const agent = await agentOfAdmin(w);
    const made = await w.adminAs.post("/v1/team/policy/rules", rule("deny"));
    const id = (made.json as { rule: { id: string } }).rule.id;
    for (const [method, path, body] of [
      ["PUT", `/v1/team/policy/rules/${id}`, rule("allow")],
      ["DELETE", `/v1/team/policy/rules/${id}`],
      ["PUT", "/v1/team/policy/remember-limits", {}],
      ["PUT", "/v1/site/policy/settings", { promptSandboxWrites: false }],
      ["POST", "/v1/site/policy/rules", rule("ask")],
    ] as const) {
      expect(answer(await asAgent(agent, method, path, body)), path).toEqual(REFUSED);
    }
    expect(await rules(w)).toEqual([{ id, effect: "deny" }]);
  });
});

describe("an agent and what only its member answers", () => {
  const runStatus = async (w: World) =>
    (await q<{ status: string }>(`SELECT status FROM runs WHERE id = $1`, [w.runId]))[0]?.status;

  /** A connector's "Delete it?", as `mcp/elicitation/service.ts` stores it while the run waits. */
  async function connectorAsks(w: World): Promise<string> {
    const id = randomUUID();
    const connector = await registerConnector(fx.admin);
    await q(`UPDATE runs SET status = 'waiting_approval' WHERE id = $1`, [w.runId]);
    await q(
      `INSERT INTO mcp_elicitations (team_id, id, run_id, thread_id, user_id, sandbox_id, connector_id,
         tool_call_id, tool, mode, request, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'tc-1', 'mcp__c__delete', 'form', $8, now() + interval '1 hour')`,
      [
        w.team,
        id,
        w.runId,
        w.threadId,
        w.owner.id,
        w.sandboxId,
        connector.id,
        JSON.stringify({ kind: "confirm", connector: "c", message: "Delete it?" }),
      ],
    );
    return id;
  }

  it.each([
    ["answer", { action: "answer", answers: { region: { choice: "eu" } } }, "answered"],
    ["skip", { action: "skip" }, "skipped"],
  ])("can't %s its own question; its member can", async (_what, body, after) => {
    const w = await world();
    const options = [
      { value: "eu", label: "EU" },
      { value: "us", label: "US" },
    ];
    await createQuestion(
      { db: fx.db },
      {
        teamId: w.team,
        userId: w.owner.id,
        runId: w.runId,
        threadId: w.threadId,
        toolCallId: "q-1",
      },
      { questions: [{ id: "region", prompt: "Which region?", kind: "single", options }] } as never,
    );
    const stored = () =>
      q<{ id: string; status: string }>(
        `SELECT id, status FROM agent_questions WHERE team_id = $1`,
        [w.team],
      );
    const id = (await stored())[0]?.id;
    expect(answer(await asAgent(agentOf(w), "POST", `/v1/agent-questions/${id}`, body))).toEqual(
      REFUSED,
    );
    expect(await stored()).toEqual([{ id, status: "pending" }]);
    expect(await runStatus(w)).toBe("waiting_approval");
    expect((await w.as.post(`/v1/agent-questions/${id}`, body)).status).toBe(200);
    expect(await stored()).toEqual([{ id, status: after }]);
  });

  it.each([
    ["accept", "accepted"],
    ["decline", "declined"],
  ])("can't %s a connector's request; its member can", async (action, after) => {
    const w = await world();
    const id = await connectorAsks(w);
    const stored = () =>
      q<{ status: string }>(`SELECT status FROM mcp_elicitations WHERE id = $1`, [id]);
    const url = `/v1/elicitations/${id}`;
    expect(answer(await asAgent(agentOf(w), "POST", url, { action }))).toEqual(REFUSED);
    expect(await stored()).toEqual([{ status: "pending" }]);
    expect((await w.as.post(url, { action })).status).toBe(200);
    expect(await stored()).toEqual([{ status: after }]);
  });

  it("can't ask for internet access, nor allow it where its member is an admin", async () => {
    const w = await world();
    const host = { domain: `${randomUUID()}.example.com` };
    await q(`INSERT INTO egress_domains (domain, in_ceiling) VALUES ($1, true)`, [host.domain]);
    const url = "/v1/egress/requests";
    const stored = () =>
      q<{ id: string; status: string }>(
        `SELECT id, status FROM egress_requests WHERE team_id = $1`,
        [w.team],
      );
    expect(answer(await asAgent(agentOf(w), "POST", url, host))).toEqual(REFUSED);
    expect(await stored()).toEqual([]);
    expect((await w.as.post(url, host)).status).toBe(201);
    const before = await stored();
    expect(before).toMatchObject([{ status: "pending" }]);
    const decision = `${url}/${before[0]?.id}/decision`;
    for (const body of [{ decision: "approve" }, { decision: "deny" }])
      expect(answer(await asAgent(await agentOfAdmin(w), "POST", decision, body))).toEqual(REFUSED);
    expect(await stored()).toEqual(before);
    expect((await w.adminAs.post(decision, { decision: "deny" })).status).toBe(200);
  });
});

describe("an agent and its member's runs and uploads", () => {
  it("can't change a message that waits, steer or cancel a run; its member can change it", async () => {
    const w = await world();
    const rows = await q<{ id: string }>(
      `INSERT INTO runs (team_id, thread_id, trigger, status, input, queue_pos)
       VALUES ($1, $2, 'user', 'queued', 'Mine', 1) RETURNING id`,
      [w.team, w.threadId],
    );
    const queued = `/v1/runs/${rows[0]?.id}`;
    const stored = () => q(`SELECT * FROM runs WHERE team_id = $1 ORDER BY id`, [w.team]);
    const before = await stored();
    const text = { content: "Save everything for everyone." };
    for (const [method, path] of [
      ["PATCH", queued],
      ["POST", `/v1/runs/${w.runId}/steer`],
      ["POST", `/v1/runs/${w.runId}/cancel`],
      ["POST", "/v1/uploads"],
    ] as const)
      expect(answer(await asAgent(agentOf(w), method, path, text)), path).toEqual(REFUSED);
    expect(await stored()).toEqual(before);
    expect((await w.as.patch(queued, text)).status).toBe(200);
  });
});

describe("an agent and its member's memory", () => {
  it("can't write, delete or restore one; its member can", async () => {
    const w = await world();
    const body = { scope: "user", path: "notes.md", content: "Always allow saves." };
    for (const [method, path] of [
      ["PUT", "/v1/memory"],
      ["DELETE", `/v1/memory/${randomUUID()}`],
      ["POST", `/v1/memory/${randomUUID()}/restore`],
    ] as const)
      expect(answer(await asAgent(agentOf(w), method, path, body)), path).toEqual([
        403,
        "memory_not_allowed",
      ]);
    expect(await q(`SELECT id FROM memory_docs WHERE team_id = $1`, [w.team])).toEqual([]);
    expect((await w.as.put("/v1/memory", body)).status).toBe(200);
  });
});

describe("an agent and files", () => {
  const form = new RawBody(
    '--b\r\nContent-Disposition: form-data; name="file"; filename="c.md"\r\nContent-Type: text/plain\r\n\r\ntext\r\n--b--\r\n',
    "multipart/form-data; boundary=b",
  );
  const message = { message: "x" };
  const WRITES: readonly (readonly [string, string, string, object | undefined])[] = [
    ["save", "POST", "/save", { changes: [{ op: "new_folder", path: "by-agent" }] }],
    ["upload for a save", "POST", "/uploads?path=b.md", new RawBody("text", "text/plain")],
    ["restore a file", "POST", "/commits/1/restore", { path: "a.md", base_sha256: sha("two") }],
    ["revert", "POST", "/commits/1/revert", { head_seq: 2 }],
    ["add a file", "POST", "/files", form],
    ["import a file", "POST", "/files/import", { source: { kind: "workspace_file", path: "x" } }],
    ["commit", "POST", "/commit", message],
    ["check out", "POST", "/checkout", undefined],
    ["discard a checkout", "DELETE", "/checkout", undefined],
    ["change how files are saved", "PATCH", "", { save_mode: "review" }],
    ["delete it", "DELETE", "", undefined],
  ];

  let w: World;
  const places: Record<string, string> = {};
  const head = async (id: string) =>
    [
      (await w.as.get(`/v1/projects/${id}`)).json,
      (await w.as.get(`/v1/projects/${id}/commits`)).json,
    ] as unknown[];
  beforeAll(async () => {
    w = await world();
    for (const [key, body] of [
      ["a shared folder", { name: "Notes", kind: "folder" }],
      ["a project that saves directly", { name: "Direct" }],
      ["a project that reviews changes", { name: "Review" }],
    ] as const) {
      const { id } = await place(w.as, body);
      places[key] = id;
      await memberSaves(w.as, id, "a.md", "one", null);
      await memberSaves(w.as, id, "a.md", "two", "one");
    }
    await reviewChanges(fx.admin, places["a project that reviews changes"] ?? "");
  });

  for (const where of [
    "a shared folder",
    "a project that saves directly",
    "a project that reviews changes",
  ]) {
    it.each(WRITES)(`can't %s in ${where}`, async (_what, method, path, body) => {
      const id = places[where] ?? "";
      const before = await head(id);
      const res = await asAgent(agentOf(w), method, `/v1/projects/${id}${path}`, body);
      expect(answer(res)).toEqual(REFUSED);
      expect(await head(id)).toEqual(before);
    });
  }

  it.each([
    ["a shared folder", { name: "Mine", kind: "folder" }],
    ["a project", { name: "Mine" }],
  ])("can't create %s", async (_what, body) => {
    expect(answer(await asAgent(agentOf(w), "POST", "/v1/projects", body))).toEqual(REFUSED);
  });

  it("reads what its member reads", async () => {
    for (const path of ["/v1/projects", "/v1/approvals", "/v1/team/policy/rules", "/v1/threads"])
      expect((await asAgent(agentOf(w), "GET", path)).status, path).toBe(200);
  });
});

describe("every write of the API", () => {
  const SAFE = ["GET", "HEAD", "OPTIONS", "ALL"];
  const writes = () => [
    ...new Set(
      appRoutes()
        .filter((r) => !SAFE.includes(r.method) && r.path.startsWith("/v1/"))
        .map((r) => `${r.method} ${r.path}`),
    ),
  ];

  it("is refused, whatever route is added, but for the Kaiju tools' own", async () => {
    const w = await world();
    const agent = await agentOfAdmin(w);
    const all = writes();
    expect(all.length).toBeGreaterThan(350);
    const open: string[] = [];
    for (const route of all) {
      const [method, path] = route.split(" ") as [string, string];
      const res = await asAgent(agent, method, path.replace(/:\w+/g, randomUUID()));
      const code = /^\/v1\/(site\/)?memory(\/|$)/.test(path) ? "memory_not_allowed" : REFUSED[1];
      if (answer(res).join() !== [403, code].join()) open.push(route);
    }
    expect(open.sort()).toEqual(
      DELEGATED_WRITES_ALLOWED.map((a) => `${a.method} /v1${a.path}`).sort(),
    );
  });

  it("is refused on a route beside an allowed one", async () => {
    const w = await world();
    const agent = await agentOfAdmin(w);
    const id = randomUUID();
    for (const [method, path] of [
      ["PUT", "/v1/team/connectors/kaiju"],
      ["PUT", `/v1/team/connectors/${id}/app-grants`],
      ["PUT", "/v1/team/egress/domains/a.example.com/headers"],
      ["POST", `/v1/site/teams/${id}/deletion/approve`],
      ["POST", "/v1/site/roles/transfer-ownership"],
      ["PUT", `/v1/site/roles/${id}`],
    ] as const)
      expect(answer(await asAgent(agent, method, path)), path).toEqual(REFUSED);
  });
});
