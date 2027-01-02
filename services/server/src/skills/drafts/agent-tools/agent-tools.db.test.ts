import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunStart } from "../../../testing/run-fixture.js";
import { RunFixture, type FakeWorkspace } from "../../../testing/run-fixture.js";
import { RawBody } from "../../../testing/browser.js";
import { MemoryObjects } from "../../../testing/memory-objects.js";
import { must } from "../../../testing/event-stream-fixture.js";
import { seedGalleryAgents } from "../../../gallery/seed.js";

/**
 * KOBE-962 end to end, through the real policy check and the wire: the agent reads and patches a
 * draft (each turn one revision, a stale rev answers the current files), members' edits during
 * the turn wait and the agent is told about them at its next run start (SB-10); the eval tool only
 * estimates while a test prompt runs at once (SB-14); refusals for other members' drafts, test
 * chats, replays and agents without the capability.
 */
const objects = new MemoryObjects();
const blobs = { objects, prefix: "kaiju/" };
const f = new RunFixture();
const CAPS = ["skill_bundles", "skill_draft_tools"];
type World = Awaited<ReturnType<RunFixture["world"]>>;

beforeAll(async () => {
  await f.setup({ blobs });
  await seedGalleryAgents(f.fx.db);
  f.fx.replica(0).deps.skillDraftAgentTools.use({ testWaitMs: 300, testPollMs: 50 });
});
afterAll(async () => {
  await f.teardown();
});

const skillMd = (body = "Be brief.") =>
  `---\nname: weekly-report\ndescription: Writes the weekly report. Use when asked for the weekly report.\n---\n# Weekly report\n${body}\n`;
const CASES =
  "cases:\n  - id: weekly\n    prompt: Write the weekly report\n    expect: { triggers: true }\n";

let seq = 0;
type Result = Record<string, unknown> & {
  ok: boolean;
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
};

/** The policy check, then the tool frame; the server's answer. */
async function call(
  ws: FakeWorkspace,
  start: { run_id: string; thread_id: string },
  tool: string,
  input: Record<string, unknown>,
  callId = `tc_${seq++}`,
  check = true,
): Promise<Result> {
  if (check) {
    const checkId = `pc_${seq++}`;
    ws.sb.send({
      v: 1,
      type: "policy.check",
      request_id: checkId,
      run_id: start.run_id,
      thread_id: start.thread_id,
      tool_call_id: callId,
      tool,
      input,
    });
    const decision = await ws.sb.until(
      () => ws.sb.frames("policy.result").find((r) => r.request_id === checkId),
      5000,
    );
    expect(decision.decision, JSON.stringify(decision)).toBe("allow");
  }
  const requestId = `sdt_${seq++}`;
  ws.sb.send({
    v: 1,
    type: "skill.draft_tool",
    request_id: requestId,
    run_id: start.run_id,
    thread_id: start.thread_id,
    tool_call_id: callId,
    tool,
    input,
  });
  return (await ws.sb.until(
    () => ws.sb.frames("skill.draft_tool_result").find((r) => r.request_id === requestId),
    10_000,
  )) as unknown as Result;
}

async function turn(w: World, threadId: string, ws: FakeWorkspace, text: string) {
  const runId = await f.message(w.owner, threadId, text);
  return { runId, start: await ws.started(runId) };
}

const rows = async <T>(text: string, params: unknown[]) =>
  (await f.fx.admin.query(text, params)).rows as T[];

const put = (w: World, id: string, path: string, rev: number, body: string) =>
  w.owner.browser.request(
    "PUT",
    `/v1/skills/drafts/${id}/files/${path}`,
    new RawBody(body, "text/plain; charset=utf-8"),
    { "if-match": `"${rev}"` },
  );

/** The revision the agent in `threadId` was told of `draftId`, once it passes `after` (or null). */
async function toldIn(draftId: string, threadId: string, after: number): Promise<number | null> {
  for (let i = 0; i < 50; i += 1) {
    const [row] = await rows<{ told: number }>(
      `SELECT told_rev AS told FROM skill_draft_thread_told WHERE draft_id = $1 AND thread_id = $2`,
      [draftId, threadId],
    );
    if (row && row.told > after) return row.told;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

async function newDraft(ws: FakeWorkspace, start: RunStart) {
  const made = await call(ws, start, "edit_skill_draft", {
    summary: "Started the weekly report skill",
    changes: [
      { op: "create", path: "SKILL.md", content: skillMd() },
      { op: "create", path: "evals/cases.yaml", content: CASES },
    ],
  });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  return made.result as { draft_id: string; rev: number; created: boolean; name: string };
}

describe("edit_skill_draft and read_skill_draft (ac-1)", () => {
  it("starts a draft early, reads and patches it, one revision per turn, stale rev answers files", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const { runId, start } = await turn(w, threadId, ws, "Make a weekly report skill");

    const draft = await newDraft(ws, start);
    expect(draft).toMatchObject({ created: true, name: "weekly-report" });
    const [row] = await rows<{
      started_from: string;
      from_thread_id: string;
      owner_user_id: string;
    }>(`SELECT started_from, from_thread_id, owner_user_id FROM skill_drafts WHERE id = $1`, [
      draft.draft_id,
    ]);
    expect(row).toEqual({
      started_from: "thread",
      from_thread_id: threadId,
      owner_user_id: w.owner.id,
    });

    const listed = await call(ws, start, "read_skill_draft", {});
    expect((listed.result?.drafts as { draft_id: string }[]).map((d) => d.draft_id)).toEqual([
      draft.draft_id,
    ]);
    const read = await call(ws, start, "read_skill_draft", { draft_id: draft.draft_id });
    expect(read.result).toMatchObject({ rev: draft.rev, contents: { "SKILL.md": skillMd() } });

    const patched = await call(ws, start, "edit_skill_draft", {
      draft_id: draft.draft_id,
      rev: draft.rev,
      summary: "Asked for a table",
      changes: [
        {
          op: "patch",
          path: "SKILL.md",
          edits: [{ old_text: "Be brief.", new_text: "Be brief. End with a table." }],
        },
        { op: "create", path: "references/style.md", content: "Short sentences." },
      ],
    });
    expect(patched.result).toMatchObject({ applied: true, created: false });
    const rev2 = patched.result?.rev as number;

    // A stale rev changes nothing and answers the current text of the files it named.
    const stale = await call(ws, start, "edit_skill_draft", {
      draft_id: draft.draft_id,
      rev: draft.rev,
      changes: [{ op: "replace", path: "SKILL.md", content: skillMd("Overwritten.") }],
    });
    expect(stale.result).toMatchObject({
      applied: false,
      status: "stale_revision",
      rev: rev2,
      contents: { "SKILL.md": skillMd("Be brief. End with a table.") },
    });

    // old_text that is not there exactly once fails the whole call.
    const missing = await call(ws, start, "edit_skill_draft", {
      draft_id: draft.draft_id,
      rev: rev2,
      changes: [{ op: "patch", path: "SKILL.md", edits: [{ old_text: "nowhere", new_text: "x" }] }],
    });
    expect(missing.error?.code).toBe("patch_failed");
    const deleted = await call(ws, start, "edit_skill_draft", {
      draft_id: draft.draft_id,
      rev: rev2,
      changes: [{ op: "delete", path: "references/style.md" }],
    });
    expect(deleted.result).toMatchObject({ applied: true, changed: ["references/style.md"] });

    // The whole turn is one revision by the agent in this run.
    const revisions = await rows<{ author_kind: string; run_id: string; summary: string }>(
      `SELECT author_kind, run_id, summary FROM skill_draft_revisions WHERE draft_id = $1 ORDER BY rev`,
      [draft.draft_id],
    );
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({ author_kind: "agent", run_id: runId });
    expect(revisions[0]?.summary).toContain("Asked for a table");

    // The chat's draft card reads the server's own record of each change.
    const saves = await w.owner.browser.get(`/v1/skills/drafts/saves?threadId=${threadId}`);
    expect(
      (saves.json.saves as { draftId: string; created: boolean }[]).map((s) => s.created),
    ).toEqual([true, false, false]);

    // A replayed call is refused (and audited); so is the same call without the capability.
    const replay = await call(ws, start, "read_skill_draft", {}, "tc_replay");
    expect(replay.ok).toBe(true);
    const again = await call(ws, start, "read_skill_draft", {}, "tc_replay", false);
    expect(again.error?.code).toBe("not_allowed");
    await expect
      .poll(async () => {
        const audited = await rows<{ target: { reason: string } }>(
          `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'sandbox.skill_draft_refused'`,
          [w.team],
        );
        return audited.map((a) => a.target.reason);
      })
      .toContain("replayed");
    ws.reply(start, "Drafted.");
    await f.until(w.team, runId, "completed");
  }, 60_000);

  it("holds a member's edit during the turn and tells the agent at its next run start (SB-10)", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const first = await turn(w, threadId, ws, "Make a weekly report skill");
    const draft = await newDraft(ws, first.start);

    const held = await put(w, draft.draft_id, "references/team.md", draft.rev, "Our team's terms.");
    expect([held.status, held.json.queued]).toEqual([202, true]);
    const during = await call(ws, first.start, "read_skill_draft", { draft_id: draft.draft_id });
    expect(during.result?.held_edits).toEqual([
      { path: "references/team.md", change: "write", by: expect.any(String) },
    ]);
    ws.reply(first.start, "Drafted.");
    await f.until(w.team, first.runId, "completed");

    // The next turn's start carries what the member changed: paths and summaries only.
    const second = await turn(w, threadId, ws, "Now add examples");
    expect(second.start.skill_draft_changes).toEqual([
      expect.objectContaining({
        draft_id: draft.draft_id,
        name: "weekly-report",
        changes: [{ path: "references/team.md", kind: "added" }],
        summaries: [expect.stringContaining("Applied 1 edit")],
      }),
    ]);
    expect(await toldIn(draft.draft_id, threadId, draft.rev)).toBeGreaterThan(draft.rev);
    ws.reply(second.start, "Ok.");
    await f.until(w.team, second.runId, "completed");

    // Told once: the turn after has nothing to say about it.
    const third = await turn(w, threadId, ws, "Thanks");
    expect(third.start.skill_draft_changes).toBeUndefined();
    ws.reply(third.start, "Ok.");
    await f.until(w.team, third.runId, "completed");
  }, 60_000);

  it("tells each conversation on the same draft on its own (KOBE-963, review L5)", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0, CAPS);
    const threadA = await f.thread(w.owner);
    const a1 = await turn(w, threadA, ws, "Make a weekly report skill");
    const draft = await newDraft(ws, a1.start);
    ws.reply(a1.start, "Drafted.");
    await f.until(w.team, a1.runId, "completed");

    // A second conversation's agent works on the same draft: it is that conversation's too.
    const threadB = await f.thread(w.owner);
    const b1 = await turn(w, threadB, ws, "Add a style guide to weekly-report");
    const edited = await call(ws, b1.start, "edit_skill_draft", {
      draft_id: draft.draft_id,
      rev: draft.rev,
      changes: [{ op: "create", path: "references/style.md", content: "Short sentences." }],
    });
    expect(edited.result).toMatchObject({ applied: true });
    const rev = edited.result?.rev as number;
    ws.reply(b1.start, "Added.");
    await f.until(w.team, b1.runId, "completed");

    // The member edits in the builder (no turn holds the draft: applied at once).
    const changed = await put(w, draft.draft_id, "references/team.md", rev, "Our team's terms.");
    expect(changed.status).toBe(200);

    // The first conversation is told, and marked told there only.
    const a2 = await turn(w, threadA, ws, "Anything new?");
    expect(a2.start.skill_draft_changes).toEqual([
      expect.objectContaining({ draft_id: draft.draft_id }),
    ]);
    expect(await toldIn(draft.draft_id, threadA, rev)).toBeGreaterThan(rev);
    ws.reply(a2.start, "Ok.");
    await f.until(w.team, a2.runId, "completed");

    // The second still hears of it at its next start (the per-draft mark lost it).
    const b2 = await turn(w, threadB, ws, "Anything new?");
    expect(b2.start.skill_draft_changes).toEqual([
      expect.objectContaining({
        draft_id: draft.draft_id,
        changes: [{ path: "references/team.md", kind: "added" }],
      }),
    ]);
    ws.reply(b2.start, "Ok.");
    await f.until(w.team, b2.runId, "completed");
  }, 60_000);

  it("never reaches another member's private draft, nor edits a shared one", async () => {
    const w = await f.world(1);
    const other = must(w.others[0], "other");
    const theirs = await other.browser.post("/v1/skills/drafts", { name: "private-one" });
    expect(theirs.status).toBe(201);
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const { runId, start } = await turn(w, threadId, ws, "Read it");
    const id = (theirs.json.draft as { id: string }).id;
    const read = await call(ws, start, "read_skill_draft", { draft_id: id });
    expect(read.error?.code).toBe("not_found");
    const edit = await call(ws, start, "edit_skill_draft", {
      draft_id: id,
      rev: 1,
      changes: [{ op: "delete", path: "SKILL.md" }],
    });
    expect(edit.error?.code).toBe("not_found");
    // Shared with the team's builders, the owner (a team admin) may read it, but the agent never
    // changes a teammate's draft unasked (review M1): co-editing stays in the builder.
    const shared = await other.browser.request(
      "PATCH",
      `/v1/skills/drafts/${id}`,
      { shared: true },
      {
        "if-match": `"1"`,
      },
    );
    expect(shared.status, JSON.stringify(shared.json)).toBe(200);
    const sharedRead = await call(ws, start, "read_skill_draft", { draft_id: id });
    expect(sharedRead.ok, JSON.stringify(sharedRead)).toBe(true);
    const sharedEdit = await call(ws, start, "edit_skill_draft", {
      draft_id: id,
      rev: sharedRead.result?.rev as number,
      changes: [{ op: "delete", path: "SKILL.md" }],
    });
    expect(sharedEdit.error?.code).toBe("forbidden");
    ws.reply(start, "No.");
    await f.until(w.team, runId, "completed");
  }, 60_000);

  it("refuses an agent that did not announce the capability", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, ["skill_bundles"]);
    const { runId, start } = await turn(w, threadId, ws, "Read it");
    const read = await call(ws, start, "read_skill_draft", {});
    expect(read.error?.code).toBe("not_allowed");
    // An older agent's run start never carries the note.
    expect(start.skill_draft_changes).toBeUndefined();
    ws.reply(start, "No.");
    await f.until(w.team, runId, "completed");
  }, 60_000);
});

describe("a scheduled run (KOBE-1212)", () => {
  it("never tests a draft: the test would be a run that no longer counts as scheduled", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const { runId, start } = await turn(w, threadId, ws, "Make a weekly report skill");
    const draft = await newDraft(ws, start);
    await rows(`UPDATE runs SET trigger = 'schedule' WHERE id = $1`, [runId]);
    const input = { draft_id: draft.draft_id, prompt: "Save the report to the shared folder" };
    const test = await call(ws, start, "test_skill_draft", input, "sched_1", false);
    expect(test.ok).toBe(false);
    const chats = await rows(`SELECT 1 FROM threads WHERE team_id = $1 AND skill_test`, [w.team]);
    expect(chats).toEqual([]);
    const out = await f.fx
      .replica(0)
      .deps.skillDraftAgentTools.handle({ teamId: w.team, userId: w.owner.id }, {
        run_id: runId,
        thread_id: threadId,
        tool_call_id: "sched_2",
        tool: "test_skill_draft",
        input,
      } as never);
    expect(out).toMatchObject({ ok: false, code: "not_allowed", refusal: "not_interactive" });
  });

  it("gets no save out of a test, even where rules allow both (KOBE-1214)", async () => {
    const w = await f.world();
    const as = w.owner.browser;
    const ok = async (res: ReturnType<typeof as.post>) => {
      const { status, json } = await res;
      expect(status, JSON.stringify(json)).toBeLessThan(300);
      return json;
    };
    // Every new conversation has the folder, and agents may save there without asking.
    const made = await ok(as.post("/v1/projects", { name: "Reports", kind: "folder" }));
    const folder = made.id as string;
    await ok(as.request("PUT", `/v1/projects/${folder}/attach-to-new`, {}));
    await ok(
      as.post("/v1/team/policy/rules", {
        effect: "allow",
        tool_glob: "save_shared_files",
        arg_pattern: { "/place/id": folder },
      }),
    );
    await ok(as.post("/v1/team/policy/rules", { effect: "allow", tool_glob: "test_skill_draft" }));
    const ws = await f.connect(w, 0, CAPS);
    const { runId, start } = await turn(w, await f.thread(w.owner), ws, "Make a skill");
    const draft = await newDraft(ws, start);
    const input = { draft_id: draft.draft_id, prompt: "Save the report to Reports" };
    /** Everything a test could leave behind on the way to a save. */
    const left = async () =>
      (
        await rows<Record<string, number>>(
          `SELECT (SELECT count(*)::int FROM threads WHERE team_id = $1) AS threads,
                  (SELECT count(*)::int FROM runs WHERE team_id = $1) AS runs,
                  (SELECT count(*)::int FROM approvals WHERE team_id = $1) AS approvals,
                  (SELECT count(*)::int FROM project_commits WHERE team_id = $1) AS versions`,
          [w.team],
        )
      )[0];
    const before = await left();
    expect(before).toEqual({ threads: 1, runs: 1, approvals: 0, versions: 0 });

    await rows(`UPDATE runs SET trigger = 'schedule' WHERE id = $1`, [runId]);
    // The rule lets the call through the policy check: the tool itself is what refuses.
    const refused = await call(ws, start, "test_skill_draft", input);
    expect(refused).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(refused.error?.message).toContain("A scheduled run never");
    expect(await left()).toEqual(before);
    expect(ws.starts().map((s) => s.run_id)).toEqual([runId]);

    // The same call of a member's own run does start a test, in a conversation with the folder:
    // the refusal above is what keeps a schedule from getting there.
    await rows(`UPDATE runs SET trigger = 'user' WHERE id = $1`, [runId]);
    const test = await call(ws, start, "test_skill_draft", input);
    expect(test.ok, JSON.stringify(test)).toBe(true);
    const attached = await rows(
      `SELECT a.folder_id FROM runs r
         JOIN thread_attached_folders a ON a.team_id = r.team_id AND a.thread_id = r.thread_id
        WHERE r.id = $1`,
      [test.result?.test_run_id],
    );
    expect(attached).toEqual([{ folder_id: folder }]);
  }, 60_000);

  it("still reads and edits a draft", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const { runId, start } = await turn(w, threadId, ws, "Make a weekly report skill");
    const draft = await newDraft(ws, start);
    await rows(`UPDATE runs SET trigger = 'schedule' WHERE id = $1`, [runId]);
    // The tools themselves, whatever the policy allows a scheduled run.
    const tool = (id: string, name: string, input: Record<string, unknown>) =>
      f.fx.replica(0).deps.skillDraftAgentTools.handle({ teamId: w.team, userId: w.owner.id }, {
        run_id: runId,
        thread_id: threadId,
        tool_call_id: id,
        tool: name,
        input,
      } as never);
    expect(await tool("sr", "read_skill_draft", { draft_id: draft.draft_id })).toMatchObject({
      ok: true,
      result: { rev: draft.rev },
    });
    const edited = await tool("se", "edit_skill_draft", {
      draft_id: draft.draft_id,
      rev: draft.rev,
      summary: "Shorter",
      changes: [{ op: "replace", path: "SKILL.md", content: skillMd("Be very brief.") }],
    });
    expect(edited).toMatchObject({ ok: true, result: { applied: true } });
  });
});

describe("evals wait for the member; test prompts do not (ac-2)", () => {
  it("estimates without starting an eval, runs a test prompt at once, refuses inside a test chat", async () => {
    const w = await f.world();
    const threadId = await f.thread(w.owner);
    const ws = await f.connect(w, 0, CAPS);
    const { runId, start } = await turn(w, threadId, ws, "Make a weekly report skill");
    const draft = await newDraft(ws, start);

    const estimate = await call(ws, start, "run_skill_draft_eval", { draft_id: draft.draft_id });
    if (estimate.ok) {
      expect(estimate.result).toMatchObject({ status: "awaiting_member", mode: "full" });
      expect(estimate.result?.estimate).toMatchObject({ executions: expect.any(Number) });
    } else {
      // A team without an eval model says why; either way nothing was started.
      expect(estimate.error?.message).toBeTruthy();
    }
    const [evals] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM skill_eval_runs WHERE team_id = $1`,
      [w.team],
    );
    expect(evals?.n).toBe(0);

    const suggested = await call(ws, start, "suggest_cases", { draft_id: draft.draft_id });
    expect(suggested.result?.existing_case_ids).toEqual(["weekly"]);
    expect(
      (suggested.result?.suggested as { expect: { triggers: boolean } }[]).some(
        (c) => !c.expect.triggers,
      ),
    ).toBe(true);

    // A test prompt: a new Workbench test chat of the draft, sent at once (no confirmation).
    const test = await call(ws, start, "test_skill_draft", {
      draft_id: draft.draft_id,
      prompt: "Write the weekly report",
    });
    expect(test.ok, JSON.stringify(test)).toBe(true);
    const testRunId = test.result?.test_run_id as string;
    const [thread] = await rows<{ skill_test: boolean; skill_draft_id: string }>(
      `SELECT t.skill_test, t.skill_draft_id FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = $1`,
      [testRunId],
    );
    expect(thread).toEqual({ skill_test: true, skill_draft_id: draft.draft_id });
    const testStart = await ws.started(testRunId);
    expect(testStart.message).toBe("Write the weekly report");

    // Inside the test chat the draft tools refuse.
    const inside = await call(ws, testStart, "read_skill_draft", {});
    expect(inside.error?.code).toBe("not_allowed");

    ws.reply(testStart, "Here is the weekly report.");
    await f.until(w.team, testRunId, "completed");
    const answer = await call(ws, start, "test_skill_draft", {
      draft_id: draft.draft_id,
      test_run_id: testRunId,
    });
    expect(answer.result).toMatchObject({
      status: "completed",
      reply: "Here is the weekly report.",
    });
    ws.reply(start, "Tested.");
    await f.until(w.team, runId, "completed");
  }, 90_000);
});
