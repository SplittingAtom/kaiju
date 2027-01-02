import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RawBody } from "../testing/browser.js";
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
import { DELEGATED_WRITES_ALLOWED, MEMBER_WRITE_AREAS } from "./delegated-writes.js";

/**
 * KOBE-1214 (Shared Folders SE4): an agent acting for its member through a delegated session changes
 * nothing in the areas where the member decides or works themselves: their approvals and the rules,
 * projects and shared folders, conversations and My files.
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

describe("every write of these areas", () => {
  const SAFE = ["GET", "HEAD", "OPTIONS", "ALL"];
  const inAreas = (path: string) =>
    MEMBER_WRITE_AREAS.some((area) => path === `/v1${area}` || path.startsWith(`/v1${area}/`));
  const writes = () => [
    ...new Set(
      appRoutes()
        .filter((r) => !SAFE.includes(r.method) && inAreas(r.path))
        .map((r) => `${r.method} ${r.path}`),
    ),
  ];

  it("is refused, whatever route is added, unless it was reviewed", async () => {
    const w = await world();
    const agent = await agentOfAdmin(w);
    const all = writes();
    expect(all.length).toBeGreaterThan(80);
    const open: string[] = [];
    for (const route of all) {
      const [method, path] = route.split(" ") as [string, string];
      const asked = path.replace(/:\w+/g, w.runId);
      const res = await asAgent(agent, method, asked);
      if (answer(res).join() !== REFUSED.join()) open.push(route);
    }
    expect(open).toEqual(DELEGATED_WRITES_ALLOWED.map((a) => `${a.method} /v1${a.path}`));
  });
});
