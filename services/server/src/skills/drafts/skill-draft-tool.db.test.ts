import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CAPABILITY_SKILL_DRAFTS, type PolicyEngine } from "@kaiju/protocol";
import { withTeam } from "@kaiju/db";
import { EventStreamFixture, must, type Person } from "../../testing/event-stream-fixture.js";
import { RawBody } from "../../testing/browser.js";
import {
  FakeSandbox,
  FakeSandboxAuth,
  isFake,
  sandboxListener,
} from "../../testing/fake-sandbox.js";
import { MemoryObjects } from "../../testing/memory-objects.js";
import { runWithAuditContext } from "../../audit/context.js";
import { replaceDraftFiles } from "./replace.js";
import { createWorkspaceSync, workspaceBlobKey } from "../../workspace-sync/index.js";

/**
 * KOBE-442 end to end: `skill.draft_save` accepted only for a connection that announced
 * `skill_drafts`, an active leased run, an allowed `save_skill_draft` call with the same input
 * hash, and files that are each under the folder with a live manifest row exactly as pushed. The
 * result is the member's private draft started from this thread (a second save updates it), never
 * a version, a submission or an eval; refusals are audited.
 */
const fx = new EventStreamFixture();
const auth = new FakeSandboxAuth();
const objects = new MemoryObjects();
const PREFIX = "kaiju/";
const silent = { error: () => {}, warn: () => {}, info: () => {} };
const LIMITS = { maxFileBytes: 1024 * 1024, maxWorkspaceBytes: 4 * 1024 * 1024, maxFiles: 50 };
const sandboxes: FakeSandbox[] = [];
let listener: Awaited<ReturnType<typeof sandboxListener>>;
let sync: ReturnType<typeof createWorkspaceSync>;

const allowAll: PolicyEngine = {
  decide: () =>
    Promise.resolve({
      effect: "allow" as const,
      risk: "write" as const,
      reasons: [{ code: "team_allow_rule" as const, stage: "user_allow" as const, message: "ok" }],
    }),
};

beforeAll(async () => {
  await fx.setup([{}], () => ({
    blobs: { objects, prefix: PREFIX },
    sandboxWire: {
      engine: allowAll,
      sweep: false,
      tuning: { batchWindowMs: 20, resultPollMs: 200, lostGraceMs: 0, helloTimeoutMs: 1_000 },
    },
  }));
  sync = createWorkspaceSync({ db: fx.db, objects, prefix: PREFIX, limits: LIMITS, log: silent });
  fx.replica(0).deps.skillDraftTool.use(sync);
  listener = await sandboxListener(fx.replica(0).deps, auth);
});

afterAll(async () => {
  for (const s of sandboxes) s.close();
  await listener.close();
  await fx.teardown();
});

interface World {
  readonly team: string;
  readonly owner: Person;
  readonly runId: string;
  readonly threadId: string;
  readonly sandboxId: string;
  readonly token: string;
}

async function world(): Promise<World> {
  const owner = await fx.person(`u${randomBytes(2).toString("hex")}`);
  const team = await fx.team(`sd-${randomBytes(3).toString("hex")}`, owner);
  const runId = await fx.run(team, owner);
  const { rows } = await fx.admin.query<{ thread_id: string }>(
    `SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2`,
    [team, runId],
  );
  const sandboxId = randomUUID();
  return {
    team,
    owner,
    runId,
    threadId: must(rows[0], "run").thread_id,
    sandboxId,
    token: auth.issue({ sandboxId, teamId: team, userId: owner.id }),
  };
}

async function started(w: World, capabilities: readonly string[] = [CAPABILITY_SKILL_DRAFTS]) {
  const sb = await FakeSandbox.connect(listener.url, w.token);
  if (!isFake(sb)) throw new Error(`upgrade refused: ${sb.status}`);
  sandboxes.push(sb);
  sb.hello(w.sandboxId, [], undefined, capabilities);
  await sb.ready();
  const res = await fx
    .replica(0)
    .deps.sandboxWire.router.startRun(
      { teamId: w.team, userId: w.owner.id },
      { runId: w.runId, threadId: w.threadId, message: "hi" },
    );
  expect(res).toEqual({ ok: true });
  return sb;
}

interface Pushed {
  readonly path: string;
  readonly rev: number;
  readonly sha256: string;
  readonly size: number;
}

/** A file the sandbox "pushed" into (team, user)'s workspace: a manifest row and its blob. */
async function push(team: string, userId: string, path: string, content: string): Promise<Pushed> {
  const data = Buffer.from(content);
  const owner = { teamId: team, userId };
  const sha256 = createHash("sha256").update(data).digest("hex");
  const key = workspaceBlobKey(PREFIX, owner, sha256);
  objects.objects.set(key, data);
  await withTeam(fx.db, team, (tx) =>
    sync.putServerFile(tx, owner, { path, sha256, size: data.length, blobKey: key }, "user"),
  );
  const { rows } = await fx.admin.query<{ rev: string }>(
    `SELECT rev FROM workspace_files WHERE team_id = $1 AND user_id = $2 AND path = $3`,
    [team, userId, path],
  );
  return { path, rev: Number(must(rows[0], "row").rev), sha256, size: data.length };
}

const skillMd = (name: string, body = "Be brief.") =>
  `---\nname: ${name}\ndescription: Does ${name} things. Use when asked about ${name}.\n---\n# ${name}\n${body}\n`;

let seq = 0;

async function check(sb: FakeSandbox, w: World, callId: string, input: Record<string, unknown>) {
  const request_id = `c${seq++}`;
  sb.send({
    v: 1,
    type: "policy.check",
    request_id,
    run_id: w.runId,
    thread_id: w.threadId,
    tool_call_id: callId,
    tool: "save_skill_draft",
    input,
  });
  return sb.until(() => sb.frames("policy.result").find((r) => r.request_id === request_id), 3000);
}

async function save(
  sb: FakeSandbox,
  w: World,
  callId: string,
  folder: string,
  files: readonly Pushed[],
) {
  const request_id = `s${seq++}`;
  sb.send({
    v: 1,
    type: "skill.draft_save",
    request_id,
    run_id: w.runId,
    thread_id: w.threadId,
    tool_call_id: callId,
    tool: "save_skill_draft",
    input: { folder },
    files,
  });
  return sb.until(
    () => sb.frames("skill.draft_save_result").find((r) => r.request_id === request_id),
    5000,
  );
}

async function allowedSave(
  sb: FakeSandbox,
  w: World,
  callId: string,
  folder: string,
  files: readonly Pushed[],
) {
  expect((await check(sb, w, callId, { folder })).decision).toBe("allow");
  return save(sb, w, callId, folder, files);
}

const rows = async <T>(text: string, params: unknown[]) =>
  (await fx.admin.query(text, params)).rows as T[];

/** The refusal audit is written off the frame path (after the answer): wait for it, not a delay. */
async function refusals(team: string): Promise<string[]> {
  for (const r of fx.replicas) await r.deps.background.idle();
  return (
    await rows<{ target: { reason: string } }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'sandbox.skill_draft_refused' ORDER BY seq`,
      [team],
    )
  ).map((r) => r.target.reason);
}

const errorCode = (r: unknown) => (r as { error?: { code: string } }).error?.code;

describe("save_skill_draft: a private Workbench draft from the conversation (ac-1, ac-2)", () => {
  it("creates the draft from the pushed files, then updates it on a second save", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(
      w.team,
      w.owner.id,
      "skills/close-helper/SKILL.md",
      skillMd("close-helper"),
    );
    const ref = await push(w.team, w.owner.id, "skills/close-helper/references/a.md", "Steps.");
    const cases = await push(
      w.team,
      w.owner.id,
      "skills/close-helper/evals/cases.yaml",
      "cases:\n  - id: one\n    prompt: Close March\n    expect: { triggers: true }\n",
    );
    // A live file the sandbox did not name is not part of the save.
    await push(w.team, w.owner.id, "skills/close-helper/stray.md", "Deleted in the sandbox.");

    const first = await allowedSave(sb, w, "call-1", "close-helper", [md, ref, cases]);
    expect(first, JSON.stringify(first)).toMatchObject({
      ok: true,
      op: "skill_draft_save",
      name: "close-helper",
      created: true,
      file_count: 3,
    });
    const draftId = (first as { draft_id: string }).draft_id;
    const [draft] = await rows<{
      owner_user_id: string;
      shared: boolean;
      started_from: string;
      from_thread_id: string;
    }>(
      `SELECT owner_user_id, shared, started_from, from_thread_id FROM skill_drafts WHERE team_id = $1 AND id = $2`,
      [w.team, draftId],
    );
    expect(draft).toEqual({
      owner_user_id: w.owner.id,
      shared: false,
      started_from: "thread",
      from_thread_id: w.threadId,
    });
    const files = await w.owner.browser.get(`/v1/skills/drafts/${draftId}`);
    expect(files.status, JSON.stringify(files.json)).toBe(200);
    expect((files.json.files as { path: string }[]).map((f) => f.path).sort()).toEqual([
      "SKILL.md",
      "evals/cases.yaml",
      "references/a.md",
    ]);

    // Second save from the same conversation: same draft, new revision, files replaced.
    const md2 = await push(
      w.team,
      w.owner.id,
      "skills/close-helper/SKILL.md",
      skillMd("close-helper", "Be thorough."),
    );
    const again = await allowedSave(sb, w, "call-2", "close-helper", [md2, cases]);
    expect(again).toMatchObject({ ok: true, draft_id: draftId, created: false, file_count: 2 });
    expect((again as { rev: number }).rev).toBeGreaterThan((first as { rev: number }).rev);
    const skill = await w.owner.browser.get(`/v1/skills/drafts/${draftId}/files/SKILL.md`);
    expect(skill.text).toContain("Be thorough.");

    const audit = await rows<{ action: string; actor_id: string; target: Record<string, unknown> }>(
      `SELECT action, actor_id, target FROM audit_log
        WHERE team_id = $1 AND action IN ('skill.draft.created', 'skill.draft.updated') ORDER BY seq`,
      [w.team],
    );
    expect(audit.map((a) => [a.action, a.actor_id, a.target.via, a.target.fromThreadId])).toEqual([
      ["skill.draft.created", w.owner.id, "tool", w.threadId],
      ["skill.draft.updated", w.owner.id, "tool", w.threadId],
    ]);
    // A private draft only: no version, no review submission, no eval.
    for (const table of ["team_skill_versions", "team_skill_reviews", "skill_eval_runs"]) {
      const n = await rows<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE team_id = $1`, [
        w.team,
      ]);
      expect(Number(n[0]?.n), table).toBe(0);
    }
  });

  it("refuses a file not as pushed, outside the folder, or a folder that isn't a skill", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(w.team, w.owner.id, "skills/x-one/SKILL.md", skillMd("x-one"));
    // Changed since the push: the live row has a newer rev.
    await push(w.team, w.owner.id, "skills/x-one/SKILL.md", skillMd("x-one", "Newer."));
    expect(errorCode(await allowedSave(sb, w, "c-stale", "x-one", [md]))).toBe("not_synced");
    // Never pushed.
    const ghost = { path: "skills/x-one/ghost.md", rev: 1, sha256: "a".repeat(64), size: 3 };
    expect(errorCode(await allowedSave(sb, w, "c-ghost", "x-one", [ghost]))).toBe("not_synced");
    // A file of another folder.
    const other = await push(w.team, w.owner.id, "notes/secret.md", "Not a skill.");
    expect(errorCode(await allowedSave(sb, w, "c-out", "x-one", [other]))).toBe("not_allowed");
    // Not a skill: no frontmatter.
    const bad = await push(w.team, w.owner.id, "skills/bad/SKILL.md", "Just text.");
    expect(errorCode(await allowedSave(sb, w, "c-bad", "bad", [bad]))).toBe("invalid_skill");
    expect(await refusals(w.team)).toEqual(["not_synced", "path_mismatch", "invalid_skill"]);
    const n = await rows<{ n: string }>(
      `SELECT count(*) AS n FROM skill_drafts WHERE team_id = $1`,
      [w.team],
    );
    expect(Number(n[0]?.n)).toBe(0);
  });
});

describe("save_skill_draft: decided by the server (ac-3, ac-5)", () => {
  it("refuses without the capability, without an allowed call, with other input, after the run", async () => {
    const w = await world();
    const md = await push(w.team, w.owner.id, "skills/y-one/SKILL.md", skillMd("y-one"));
    const plain = await started(w, []);
    expect(errorCode(await allowedSave(plain, w, "c-cap", "y-one", [md]))).toBe("not_allowed");
    plain.close();

    const w2 = await world();
    const md2 = await push(w2.team, w2.owner.id, "skills/y-one/SKILL.md", skillMd("y-one"));
    const sb = await started(w2);
    // No policy check allowed this call (a policy deny leaves none either).
    expect(errorCode(await save(sb, w2, "c-none", "y-one", [md2]))).toBe("not_allowed");
    // Allowed for another folder.
    expect((await check(sb, w2, "c-other", { folder: "z-one" })).decision).toBe("allow");
    expect(errorCode(await save(sb, w2, "c-other", "y-one", [md2]))).toBe("not_allowed");
    // The run ended.
    expect((await check(sb, w2, "c-late", { folder: "y-one" })).decision).toBe("allow");
    await fx.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      w2.runId,
    ]);
    expect(errorCode(await save(sb, w2, "c-late", "y-one", [md2]))).toBe("not_allowed");

    expect(await refusals(w.team)).toEqual(["capability_missing"]);
    expect(await refusals(w2.team)).toEqual(["not_allowed", "input_mismatch", "run_not_active"]);
  });

  it("reads only the caller's own workspace in the caller's team (cross-team)", async () => {
    const w = await world();
    const sb = await started(w);
    // The same path pushed by another member in another team: not this workspace's row.
    const stranger = await world();
    const theirs = await push(
      stranger.team,
      stranger.owner.id,
      "skills/theirs/SKILL.md",
      skillMd("theirs"),
    );
    expect(errorCode(await allowedSave(sb, w, "c-x", "theirs", [theirs]))).toBe("not_synced");
    const n = await rows<{ n: string }>(
      `SELECT count(*) AS n FROM skill_drafts WHERE team_id IN ($1, $2)`,
      [w.team, stranger.team],
    );
    expect(Number(n[0]?.n)).toBe(0);
  });
});

/** A save frame as the agent sends it, for calling the tool directly (no wire). */
const frameOf = (w: World, callId: string, folder: string, files: readonly Pushed[]) => ({
  v: 1 as const,
  type: "skill.draft_save" as const,
  request_id: `d${seq++}`,
  run_id: w.runId,
  thread_id: w.threadId,
  tool_call_id: callId,
  tool: "save_skill_draft" as const,
  input: { folder },
  files: [...files],
});
const tool = () => fx.replica(0).deps.skillDraftTool;
const target = (w: World) => ({ teamId: w.team, userId: w.owner.id });
const draftsOf = (w: World) =>
  rows<{ id: string; synced_rev: number | null; shared: boolean }>(
    `SELECT id, synced_rev, shared FROM skill_drafts WHERE team_id = $1 ORDER BY created_at`,
    [w.team],
  );
const ifMatch = (rev: number) => ({ "if-match": `"${rev}"` });

describe("save_skill_draft: review fixes (KOBE-442 review)", () => {
  it("H1: two saves at once from one conversation make one draft and one update", async () => {
    const w = await world();
    const md = await push(w.team, w.owner.id, "skills/race-one/SKILL.md", skillMd("race-one"));
    const [a, b] = await Promise.all([
      tool().save(target(w), frameOf(w, "r1", "race-one", [md])),
      tool().save(target(w), frameOf(w, "r2", "race-one", [md])),
    ]);
    expect([a, b].map((r) => r.ok)).toEqual([true, true]);
    expect([a, b].map((r) => (r.ok ? r.created : null)).sort()).toEqual([false, true]);
    expect(await draftsOf(w)).toHaveLength(1);
  });

  it("M1: one allowed call is one save; a replay with other files is refused and audited", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(w.team, w.owner.id, "skills/once/SKILL.md", skillMd("once"));
    expect((await allowedSave(sb, w, "call-1", "once", [md])).ok).toBe(true);
    const other = await push(w.team, w.owner.id, "skills/once/SKILL.md", skillMd("once", "Other."));
    expect(errorCode(await save(sb, w, "call-1", "once", [other]))).toBe("not_allowed");
    expect(await refusals(w.team)).toEqual(["replayed"]);
    const [draft] = await draftsOf(w);
    const md2 = await w.owner.browser.get(
      `/v1/skills/drafts/${must(draft, "draft").id}/files/SKILL.md`,
    );
    expect(md2.text).not.toContain("Other.");
  });

  it("KOBE-1094: an answered call stays used after the connection's cache is gone", async () => {
    const w = await world();
    const first = await started(w);
    const md = await push(w.team, w.owner.id, "skills/durable/SKILL.md", skillMd("durable"));
    expect((await allowedSave(first, w, "call-d", "durable", [md])).ok).toBe(true);
    // A new connection starts with an empty allowance cache (as after eviction).
    first.close();
    const sb = await FakeSandbox.connect(listener.url, w.token);
    if (!isFake(sb)) throw new Error(`upgrade refused: ${sb.status}`);
    sandboxes.push(sb);
    sb.hello(w.sandboxId, [{ run_id: w.runId, thread_id: w.threadId, last_seq: 0 }], undefined, [
      CAPABILITY_SKILL_DRAFTS,
    ]);
    await sb.ready();
    const other = await push(
      w.team,
      w.owner.id,
      "skills/durable/SKILL.md",
      skillMd("durable", "Again."),
    );
    expect(errorCode(await allowedSave(sb, w, "call-d", "durable", [other]))).toBe("not_allowed");
    expect(await refusals(w.team)).toEqual(["replayed"]);
    // A replay with other input is still bound to the input first allowed.
    expect((await check(sb, w, "call-d", { folder: "elsewhere" })).decision).toBe("allow");
    expect(errorCode(await save(sb, w, "call-d", "elsewhere", [other]))).toBe("not_allowed");
    expect(await refusals(w.team)).toEqual(["replayed", "input_mismatch"]);
    // Another tool call id still works.
    expect((await allowedSave(sb, w, "call-e", "durable", [other])).ok).toBe(true);
    const [draft] = await draftsOf(w);
    expect(draft).toBeDefined();
    const answered = await rows<{ tool_call_id: string }>(
      `SELECT tool_call_id FROM policy_answered_calls WHERE team_id = $1 AND run_id = $2 ORDER BY tool_call_id`,
      [w.team, w.runId],
    );
    expect(answered.map((r) => r.tool_call_id)).toEqual(["call-d", "call-e"]);
  });

  it("KOBE-961: sharing or a member's edit never sends the agent to a second draft", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(w.team, w.owner.id, "skills/kept/SKILL.md", skillMd("kept"));
    const first = (await allowedSave(sb, w, "k1", "kept", [md])) as {
      draft_id: string;
      rev: number;
    };
    const id = first.draft_id;
    // The agent's save holds the draft for its turn: the member's edits wait for its end.
    const shared = await w.owner.browser.request(
      "PATCH",
      `/v1/skills/drafts/${id}`,
      { shared: true },
      ifMatch(first.rev),
    );
    expect(shared.status, JSON.stringify(shared.json)).toBe(200);
    const held = await w.owner.browser.request(
      "PUT",
      `/v1/skills/drafts/${id}/files/references/note.md`,
      new RawBody("Mine.", "text/plain; charset=utf-8"),
      ifMatch(shared.json.draft.rev as number),
    );
    expect([held.status, held.json.queued]).toEqual([202, true]);
    // The turn ends: the held edit lands on top.
    await fx.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      w.runId,
    ]);
    const after = await w.owner.browser.get(`/v1/skills/drafts/${id}`);
    expect((after.json.files as { path: string }[]).map((f) => f.path).sort()).toEqual([
      "SKILL.md",
      "references/note.md",
    ]);
    // The next turn's save merges: the agent's SKILL.md, the member's note stays.
    await fx.admin.query(`UPDATE runs SET status = 'running', ended_at = NULL WHERE id = $1`, [
      w.runId,
    ]);
    const md2 = await push(w.team, w.owner.id, "skills/kept/SKILL.md", skillMd("kept", "Two."));
    const second = await allowedSave(sb, w, "k2", "kept", [md2]);
    expect(second).toMatchObject({ ok: true, draft_id: id, created: false });
    expect(second).not.toHaveProperty("new_because");
    const files = await w.owner.browser.get(`/v1/skills/drafts/${id}`);
    expect((files.json.files as { path: string }[]).map((f) => f.path).sort()).toEqual([
      "SKILL.md",
      "references/note.md",
    ]);
    expect((await w.owner.browser.get(`/v1/skills/drafts/${id}/files/SKILL.md`)).text).toContain(
      "Two.",
    );
    const revs = await w.owner.browser.get(`/v1/skills/drafts/${id}/revisions`);
    const head = (revs.json.revisions as { author: { kind: string }; runId: string }[])[0];
    expect(head).toMatchObject({ author: { kind: "agent" }, runId: w.runId });
    expect(await draftsOf(w)).toHaveLength(1);
  });

  it("KOBE-961: a file both changed keeps the member's content, and says so", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(w.team, w.owner.id, "skills/both/SKILL.md", skillMd("both"));
    const first = (await allowedSave(sb, w, "b1", "both", [md])) as { draft_id: string };
    await fx.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      w.runId,
    ]);
    const draft = await w.owner.browser.get(`/v1/skills/drafts/${first.draft_id}`);
    const mine = await w.owner.browser.request(
      "PUT",
      `/v1/skills/drafts/${first.draft_id}/files/SKILL.md`,
      new RawBody(skillMd("both", "Member's words."), "text/plain; charset=utf-8"),
      ifMatch(draft.json.draft.rev as number),
    );
    expect(mine.status, JSON.stringify(mine.json)).toBe(200);
    await fx.admin.query(`UPDATE runs SET status = 'running', ended_at = NULL WHERE id = $1`, [
      w.runId,
    ]);
    const md2 = await push(w.team, w.owner.id, "skills/both/SKILL.md", skillMd("both", "Agent's."));
    expect((await allowedSave(sb, w, "b2", "both", [md2])).ok).toBe(true);
    const text = (await w.owner.browser.get(`/v1/skills/drafts/${first.draft_id}/files/SKILL.md`))
      .text;
    expect(text).toContain("Member's words.");
    const revs = await w.owner.browser.get(`/v1/skills/drafts/${first.draft_id}/revisions`);
    expect((revs.json.revisions as { summary: string }[])[0]?.summary).toBe(
      "Saved from the conversation: 0 files changed; kept your changes to SKILL.md",
    );
    expect(await draftsOf(w)).toHaveLength(1);
  });

  it("KOBE-961 review M1: a merge that breaks the draft's limits or paths is refused", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(w.team, w.owner.id, "skills/lim/SKILL.md", skillMd("lim"));
    const first = (await allowedSave(sb, w, "m1", "lim", [md])) as { draft_id: string };
    const id = first.draft_id;
    const endTurn = () =>
      fx.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
        w.runId,
      ]);
    const resume = () =>
      fx.admin.query(`UPDATE runs SET status = 'running', ended_at = NULL WHERE id = $1`, [
        w.runId,
      ]);
    const memberPut = async (path: string, body: string | Uint8Array) => {
      const draft = await w.owner.browser.get(`/v1/skills/drafts/${id}`);
      const res = await w.owner.browser.request(
        "PUT",
        `/v1/skills/drafts/${id}/files/${path}`,
        new RawBody(body, "application/octet-stream"),
        ifMatch(draft.json.draft.rev as number),
      );
      expect(res.status, JSON.stringify(res.json)).toBe(200);
    };
    await endTurn();
    // A member file named like the agent's new folder: the merge would clash.
    await memberPut("scripts", "a file");
    await resume();
    const clash = await push(w.team, w.owner.id, "skills/lim/scripts/x.py", "print(1)");
    expect(errorCode(await allowedSave(sb, w, "m2", "lim", [md, clash]))).toBe("invalid_skill");
    // Member bytes plus the agent's would pass 5 MiB.
    await endTurn();
    await memberPut("assets/big.bin", new Uint8Array(4_500_000).fill(1));
    await resume();
    const big = await push(w.team, w.owner.id, "skills/lim/assets/more.txt", "x".repeat(900_000));
    expect(errorCode(await allowedSave(sb, w, "m3", "lim", [md, big]))).toBe("too_large");
    // 200 files with the member's: one more from the agent is too many.
    await endTurn();
    await fx.admin.query(
      `DELETE FROM skill_draft_files WHERE draft_id = $1 AND path <> 'SKILL.md'`,
      [id],
    );
    await fx.admin.query(
      `INSERT INTO skill_draft_files (team_id, draft_id, path, text_content, size, updated_by)
       SELECT $1, $2, 'references/m' || g || '.md', 'm', 1, $3 FROM generate_series(1, 199) g`,
      [w.team, id, w.owner.id],
    );
    await resume();
    const extra = await push(w.team, w.owner.id, "skills/lim/references/agent.md", "a");
    expect(errorCode(await allowedSave(sb, w, "m4", "lim", [md, extra]))).toBe("too_many_files");
    expect(await draftsOf(w)).toHaveLength(1);
  });

  it("KOBE-961 review L2: a member's whole-folder save during an agent turn is refused", async () => {
    const w = await world();
    const md = await push(w.team, w.owner.id, "skills/fold/SKILL.md", skillMd("fold"));
    const saved = await tool().save(target(w), frameOf(w, "f1", "fold", [md]));
    if (!saved.ok) throw new Error(saved.message);
    const ctx = {
      db: fx.db,
      teamId: w.team,
      viewer: { userId: w.owner.id, role: "team_admin" as const },
    };
    const files = new Map([["SKILL.md", new TextEncoder().encode(skillMd("fold", "Mine."))]]);
    expect(await replaceDraftFiles(ctx, saved.draftId, files)).toMatchObject({
      ok: false,
      error: "agent_turn",
    });
    await fx.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      w.runId,
    ]);
    const after = await runWithAuditContext(
      { actor: { kind: "user", id: w.owner.id }, ip: null, userAgent: null },
      () => replaceDraftFiles(ctx, saved.draftId, files),
    );
    expect(after.ok).toBe(true);
  });

  it("L1, L3: the skill must be named after its folder; success audits name the tool call", async () => {
    const w = await world();
    const sb = await started(w);
    const md = await push(w.team, w.owner.id, "skills/folder-a/SKILL.md", skillMd("other-name"));
    expect(errorCode(await allowedSave(sb, w, "n1", "folder-a", [md]))).toBe("invalid_skill");
    const ok = await push(w.team, w.owner.id, "skills/folder-b/SKILL.md", skillMd("folder-b"));
    expect((await allowedSave(sb, w, "n2", "folder-b", [ok])).ok).toBe(true);
    const audit = await rows<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'skill.draft.created'`,
      [w.team],
    );
    expect(audit.map((a) => [a.target.runId, a.target.toolCallId])).toEqual([[w.runId, "n2"]]);
  });

  it("a rename into another saved draft's name is refused (name_taken)", async () => {
    const w = await world();
    const a = await push(w.team, w.owner.id, "skills/one-a/SKILL.md", skillMd("one-a"));
    const b = await push(w.team, w.owner.id, "skills/one-b/SKILL.md", skillMd("one-b"));
    expect((await tool().save(target(w), frameOf(w, "x1", "one-a", [a]))).ok).toBe(true);
    const second = await tool().save(target(w), frameOf(w, "x2", "one-b", [b]));
    if (!second.ok) throw new Error(second.message);
    const rename = (rev: number) =>
      w.owner.browser.request(
        "PUT",
        `/v1/skills/drafts/${second.draftId}/files/SKILL.md`,
        new RawBody(skillMd("one-a"), "text/plain; charset=utf-8"),
        ifMatch(rev),
      );
    // During the agent's turn the edit is held (KOBE-961); applied after it, the name stays.
    expect((await rename(second.rev)).status).toBe(202);
    await fx.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      w.runId,
    ]);
    const after = await w.owner.browser.get(`/v1/skills/drafts/${second.draftId}`);
    expect(after.json.draft).toMatchObject({ name: "one-b", rev: second.rev + 1 });
    const renamed = await rename(after.json.draft.rev as number);
    expect([renamed.status, renamed.json.code]).toEqual([409, "name_taken"]);
  });

  it("refuses a run of another member or another thread, a spent rate and a full draft cap", async () => {
    const w = await world();
    const md = await push(w.team, w.owner.id, "skills/caps/SKILL.md", skillMd("caps"));
    // Another member of the team naming the owner's run.
    const other = await fx.person(`m${randomBytes(2).toString("hex")}`);
    await fx.addMember(w.team, other);
    await push(w.team, other.id, "skills/caps/SKILL.md", skillMd("caps"));
    const theirs = await tool().save(
      { teamId: w.team, userId: other.id },
      frameOf(w, "o1", "caps", [md]),
    );
    expect(theirs).toMatchObject({ ok: false, code: "not_allowed", refusal: "run_not_active" });
    // A thread that is not the run's.
    const elsewhere = { ...frameOf(w, "o2", "caps", [md]), thread_id: randomUUID() };
    expect(await tool().save(target(w), elsewhere)).toMatchObject({ code: "not_allowed" });
    // The member's draft cap.
    await fx.admin.query(
      `INSERT INTO skill_drafts (team_id, owner_user_id, name, updated_by)
       SELECT $1, $2, 'filler-' || g, $2 FROM generate_series(1, 50) g`,
      [w.team, w.owner.id],
    );
    expect(await tool().save(target(w), frameOf(w, "o3", "caps", [md]))).toMatchObject({
      ok: false,
      code: "draft_limit",
    });
    // The shared upload rate (30 per 10 minutes, review L2: shared on purpose).
    await fx.admin.query(
      `INSERT INTO kobe_rate_limits (key, count, window_start, expires_at) VALUES ($1, 1000, $2, $2::bigint + 3600000)
       ON CONFLICT (key) DO UPDATE SET count = 1000, window_start = $2, expires_at = EXCLUDED.expires_at`,
      [`kobe:skill-upload:${w.owner.id}`, Date.now()],
    );
    expect(await tool().save(target(w), frameOf(w, "o4", "caps", [md]))).toMatchObject({
      ok: false,
      code: "rate_limited",
    });
  });
});
