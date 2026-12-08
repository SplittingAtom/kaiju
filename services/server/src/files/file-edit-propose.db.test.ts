import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CAPABILITY_FILE_EDITS,
  FILE_EDIT_CONTENT_MAX_BYTES,
  FILE_EDIT_PROPOSALS_MAX_BYTES,
  fileEditProposalsResponseSchema,
  type PolicyEngine,
} from "@kaiju/protocol";
import { withTeam } from "@kaiju/db";
import { EventStreamFixture, must, type Person } from "../testing/event-stream-fixture.js";
import { FakeSandbox, FakeSandboxAuth, isFake, sandboxListener } from "../testing/fake-sandbox.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { createWorkspaceSync, workspaceBlobKey } from "../workspace-sync/index.js";
import { appendRunEvents } from "../event-stream/append.js";

/**
 * KOBE-462 end to end (spec FE8, FE9): `file.edit_propose` accepted only for a connection that
 * announced `file_edits`, an active leased run and an allowed `propose_file_edit` call with the
 * same input, taken once. It writes no file: the proposal (path, base version, content, summary)
 * is the run's `file.edit_proposed` event, which the thread's owner reads back after a reload.
 */
const fx = new EventStreamFixture();
const auth = new FakeSandboxAuth();
const objects = new MemoryObjects();
const silent = { error: () => {}, warn: () => {}, info: () => {} };
const LIMITS = { maxFileBytes: 1024 * 1024, maxWorkspaceBytes: 4 * 1024 * 1024, maxFiles: 50 };
const sandboxes: FakeSandbox[] = [];
let listener: Awaited<ReturnType<typeof sandboxListener>>;
let sync: ReturnType<typeof createWorkspaceSync>;

const allowAll: PolicyEngine = {
  decide: () =>
    Promise.resolve({
      effect: "allow" as const,
      risk: "read" as const,
      reasons: [{ code: "risk_read" as const, stage: "risk_class" as const, message: "ok" }],
    }),
};

beforeAll(async () => {
  await fx.setup([{}], () => ({
    sandboxWire: {
      engine: allowAll,
      sweep: false,
      tuning: { batchWindowMs: 20, resultPollMs: 200, lostGraceMs: 0, helloTimeoutMs: 1_000 },
    },
  }));
  sync = createWorkspaceSync({ db: fx.db, objects, prefix: "", limits: LIMITS, log: silent });
  fx.replica(0).deps.fileEditBases.use(sync);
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
  readonly reader: Person;
  readonly runId: string;
  readonly threadId: string;
  readonly sandboxId: string;
  readonly token: string;
}

async function world(): Promise<World> {
  const owner = await fx.person(`u${randomBytes(2).toString("hex")}`);
  const reader = await fx.person(`r${randomBytes(2).toString("hex")}`);
  const team = await fx.team(`fe-${randomBytes(3).toString("hex")}`, owner, [reader]);
  const runId = await fx.run(team, owner);
  const { rows } = await fx.admin.query<{ thread_id: string }>(
    `SELECT thread_id FROM runs WHERE team_id = $1 AND id = $2`,
    [team, runId],
  );
  const sandboxId = randomUUID();
  return {
    team,
    owner,
    reader,
    runId,
    threadId: must(rows[0], "run").thread_id,
    sandboxId,
    token: auth.issue({ sandboxId, teamId: team, userId: owner.id }),
  };
}

async function started(w: World, capabilities: readonly string[] = [CAPABILITY_FILE_EDITS]) {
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

async function seed(w: World, path: string, content: string, area: "user" | "projects" = "user") {
  const data = Buffer.from(content);
  const owner = { teamId: w.team, userId: w.owner.id };
  const sha256 = createHash("sha256").update(data).digest("hex");
  const key =
    area === "user" ? workspaceBlobKey("", owner, sha256) : `teams/${w.team}/projects/${sha256}`;
  objects.objects.set(key, data);
  await withTeam(fx.db, w.team, (tx) =>
    sync.putServerFile(tx, owner, { path, sha256, size: data.length, blobKey: key }, area),
  );
  return sha256;
}

let seq = 0;
type Input = {
  path: string;
  summary: string;
  content?: string;
  edits?: { old: string; new: string }[];
};

async function check(sb: FakeSandbox, w: World, callId: string, input: Input) {
  const request_id = `c${seq++}`;
  sb.send({
    v: 1,
    type: "policy.check",
    request_id,
    run_id: w.runId,
    thread_id: w.threadId,
    tool_call_id: callId,
    tool: "propose_file_edit",
    input,
  });
  return sb.until(() => sb.frames("policy.result").find((r) => r.request_id === request_id), 3000);
}

async function propose(sb: FakeSandbox, w: World, callId: string, input: Input) {
  const request_id = `p${seq++}`;
  sb.send({
    v: 1,
    type: "file.edit_propose",
    request_id,
    run_id: w.runId,
    thread_id: w.threadId,
    tool_call_id: callId,
    tool: "propose_file_edit",
    input,
  });
  return sb.until(
    () => sb.frames("file.edit_propose_result").find((r) => r.request_id === request_id),
    5000,
  );
}

async function allowed(sb: FakeSandbox, w: World, callId: string, input: Input) {
  expect((await check(sb, w, callId, input)).decision).toBe("allow");
  return propose(sb, w, callId, input);
}

const errorCode = (r: unknown) => (r as { error?: { code: string } }).error?.code;

async function proposalEvents(team: string, runId: string) {
  const { rows } = await fx.admin.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM run_events WHERE team_id = $1 AND run_id = $2
        AND type = 'file.edit_proposed' ORDER BY seq`,
    [team, runId],
  );
  return rows.map((r) => r.payload);
}

async function liveSha(w: World, path: string): Promise<string | undefined> {
  const { rows } = await fx.admin.query<{ sha256: string }>(
    `SELECT sha256 FROM workspace_files WHERE team_id = $1 AND user_id = $2 AND path = $3`,
    [w.team, w.owner.id, path],
  );
  return rows[0]?.sha256;
}

describe("propose_file_edit (KOBE-462, ac-4)", () => {
  it("records the proposal on the run and writes nothing", async () => {
    const w = await world();
    const sb = await started(w);
    const base = await seed(w, "notes/plan.md", "# Plan\n");
    const input = {
      path: "/workspace/notes/plan.md",
      content: "# Plan\n\nShip it.\n",
      summary: "Adds the last step",
    };
    const result = await allowed(sb, w, "call-1", input);
    expect(result).toMatchObject({
      ok: true,
      op: "file_edit_propose",
      status: "awaiting_user",
      path: "notes/plan.md",
      base_sha256: base,
    });
    expect(await proposalEvents(w.team, w.runId)).toEqual([
      {
        tool_call_id: "call-1",
        proposal_id: expect.any(String),
        path: "notes/plan.md",
        base_sha256: base,
        content: input.content,
        summary: input.summary,
      },
    ]);
    expect(await liveSha(w, "notes/plan.md")).toBe(base);
  });

  it("is readable by the thread's owner after a reload, and by nobody else", async () => {
    const w = await world();
    const sb = await started(w);
    const base = await seed(w, "a.md", "a\n");
    await allowed(sb, w, "call-1", { path: "a.md", content: "b\n", summary: "b" });
    const res = await w.owner.browser.get(`/v1/threads/${w.threadId}/file-edit-proposals`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const { proposals } = fileEditProposalsResponseSchema.parse(res.json);
    expect(proposals).toMatchObject([
      {
        tool_call_id: "call-1",
        run_id: w.runId,
        path: "a.md",
        base_sha256: base,
        content: "b\n",
        summary: "b",
      },
    ]);
    await fx.activate(w.reader, w.team);
    const other = await w.reader.browser.get(`/v1/threads/${w.threadId}/file-edit-proposals`);
    expect(other.status).toBe(404);
  });

  it("refuses internal and read-only paths, and paths outside /workspace", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "projects/p/spec.md", "spec\n", "projects");
    const cases: [string, string][] = [
      ["missing/", "invalid_path"],
      [".kaiju/state.md", "not_found"],
      ["projects/p/spec.md", "read_only"],
      ["/etc/passwd", "invalid_path"],
    ];
    for (const [i, [path, code]] of cases.entries()) {
      const r = await allowed(sb, w, `call-${i}`, { path, content: "x", summary: "x" });
      expect(errorCode(r), path).toBe(code);
    }
    expect(await proposalEvents(w.team, w.runId)).toEqual([]);
  });

  it("needs the capability, an allowed call with the same input, and takes it once", async () => {
    const w = await world();
    await seed(w, "a.md", "a\n");
    const input = { path: "a.md", content: "b\n", summary: "b" };
    const old = await started(w, []);
    expect(errorCode(await allowed(old, w, "call-0", input))).toBe("not_allowed");
    old.close();

    const w2 = await world();
    await seed(w2, "a.md", "a\n");
    const sb = await started(w2);
    // Never checked.
    expect(errorCode(await propose(sb, w2, "call-1", input))).toBe("not_allowed");
    // Checked with other content.
    expect((await check(sb, w2, "call-2", input)).decision).toBe("allow");
    expect(errorCode(await propose(sb, w2, "call-2", { ...input, content: "evil\n" }))).toBe(
      "not_allowed",
    );
    // Taken once.
    expect((await check(sb, w2, "call-3", input)).decision).toBe("allow");
    expect((await propose(sb, w2, "call-3", input)).ok).toBe(true);
    expect(errorCode(await propose(sb, w2, "call-3", input))).toBe("not_allowed");
    expect(await proposalEvents(w2.team, w2.runId)).toHaveLength(1);
  });
});

describe("chained proposals (KOBE-878, html-iteration HI10)", () => {
  /** Records a proposal of another conversation of the same member (its own run and thread). */
  async function elsewhere(w: World, path: string, base: string) {
    const otherRun = await fx.run(w.team, w.owner);
    const id = randomUUID();
    await fx.admin.query(
      `INSERT INTO run_events (team_id, run_id, type, payload)
       VALUES ($1, $2, 'file.edit_proposed', $3)`,
      [
        w.team,
        otherRun,
        JSON.stringify({
          tool_call_id: "other-call",
          proposal_id: id,
          path,
          base_sha256: base,
          content: "elsewhere\n",
          summary: "From another conversation",
        }),
      ],
    );
    return id;
  }

  it("builds on the conversation's pending proposal to the same file, never on another's", async () => {
    const w = await world();
    const sb = await started(w);
    const base = await seed(w, "page.html", "<p>v1</p>\n");
    const foreign = await elsewhere(w, "page.html", base);
    expect(
      (await allowed(sb, w, "call-1", { path: "page.html", content: "<p>v2</p>\n", summary: "2" }))
        .ok,
    ).toBe(true);
    // Another file of the same conversation does not count.
    await seed(w, "other.md", "o\n");
    await allowed(sb, w, "call-x", { path: "other.md", content: "p\n", summary: "x" });
    expect(
      (await allowed(sb, w, "call-2", { path: "page.html", content: "<p>v3</p>\n", summary: "3" }))
        .ok,
    ).toBe(true);
    const [first, , second] = await proposalEvents(w.team, w.runId);
    expect(first).not.toHaveProperty("based_on_proposal_id");
    expect(second).toMatchObject({ base_sha256: base, based_on_proposal_id: first?.proposal_id });
    expect(second?.based_on_proposal_id).not.toBe(foreign);
    // The next one builds on the newest.
    await allowed(sb, w, "call-3", { path: "page.html", content: "<p>v4</p>\n", summary: "4" });
    const events = await proposalEvents(w.team, w.runId);
    expect(events[3]).toMatchObject({ based_on_proposal_id: second?.proposal_id });
  });

  it("does not build on a proposal once the file changed (committed, or edited since)", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "notes.md", "a\n");
    await allowed(sb, w, "call-1", { path: "notes.md", content: "b\n", summary: "b" });
    const now = await seed(w, "notes.md", "b\n"); // the member committed it
    await allowed(sb, w, "call-2", { path: "notes.md", content: "c\n", summary: "c" });
    const [, second] = await proposalEvents(w.team, w.runId);
    expect(second).toMatchObject({ base_sha256: now });
    expect(second).not.toHaveProperty("based_on_proposal_id");
  });

  it("chains proposed new files too, while the file still does not exist", async () => {
    const w = await world();
    const sb = await started(w);
    await allowed(sb, w, "call-1", { path: "fresh.md", content: "one\n", summary: "1" });
    await allowed(sb, w, "call-2", { path: "fresh.md", content: "two\n", summary: "2" });
    const [first, second] = await proposalEvents(w.team, w.runId);
    expect(second).not.toHaveProperty("base_sha256");
    expect(second).toMatchObject({ based_on_proposal_id: first?.proposal_id });
  });
});

describe("edit-list proposals (KOBE-879, html-iteration HI11)", () => {
  const PAGE = "<h1>Markets</h1>\n<ul>\n<li>Vienna</li>\n<li>Prague</li>\n</ul>\n";
  const EDITED = "<h1>Christmas Markets</h1>\n<ul>\n<li>Vienna</li>\n<li>Dresden</li>\n</ul>\n";
  const EDITS = [
    { old: "<h1>Markets</h1>", new: "<h1>Christmas Markets</h1>" },
    { old: "<li>Prague</li>", new: "<li>Dresden</li>" },
  ];
  const strip = (e: Record<string, unknown> | undefined) => {
    const { tool_call_id: _c, proposal_id: _p, ...rest } = e ?? {};
    return rest;
  };

  it("records the same proposal as the whole edited content (ac-1)", async () => {
    const w = await world();
    const sb = await started(w);
    const base = await seed(w, "market.html", PAGE);
    const viaEdits = await allowed(sb, w, "call-e", {
      path: "/workspace/market.html",
      edits: EDITS,
      summary: "Renames and swaps a city",
    });
    expect(viaEdits).toMatchObject({ ok: true, path: "market.html", base_sha256: base });

    const w2 = await world();
    const sb2 = await started(w2);
    await seed(w2, "market.html", PAGE);
    await allowed(sb2, w2, "call-c", {
      path: "/workspace/market.html",
      content: EDITED,
      summary: "Renames and swaps a city",
    });
    const [edited] = await proposalEvents(w.team, w.runId);
    const [whole] = await proposalEvents(w2.team, w2.runId);
    expect(edited).toMatchObject({ content: EDITED, base_sha256: base });
    expect(edited).not.toHaveProperty("edits");
    expect(strip(edited)).toEqual(strip(whole));
    expect(await liveSha(w, "market.html")).toBe(base);
  });

  it("fails a missing or repeated match naming the edit, recording nothing (ac-2)", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "market.html", PAGE);
    const missing = await allowed(sb, w, "call-1", {
      path: "market.html",
      edits: [...EDITS.slice(0, 1), { old: "<li>Berlin</li>", new: "<li>Bonn</li>" }],
      summary: "x",
    });
    expect(errorCode(missing)).toBe("edit_failed");
    const missingMessage = (missing as { error: { message: string } }).error.message;
    expect(missingMessage).toContain("edits[1]");
    expect(missingMessage).toContain("<li>Berlin</li>");
    const repeated = await allowed(sb, w, "call-2", {
      path: "market.html",
      edits: [{ old: "<li>", new: "<li class=city>" }],
      summary: "x",
    });
    expect(errorCode(repeated)).toBe("edit_failed");
    expect((repeated as { error: { message: string } }).error.message).toMatch(
      /edits\[0\].*2 times/,
    );
    expect(await proposalEvents(w.team, w.runId)).toEqual([]);
  });

  it("applies to the pending proposal it builds on (HI10), the text the review compares to", async () => {
    const w = await world();
    const sb = await started(w);
    const base = await seed(w, "market.html", PAGE);
    await allowed(sb, w, "call-1", { path: "market.html", content: EDITED, summary: "1" });
    await allowed(sb, w, "call-2", {
      path: "market.html",
      edits: [{ old: "<li>Dresden</li>", new: "<li>Dresden</li>\n<li>Nuremberg</li>" }],
      summary: "2",
    });
    const [first, second] = await proposalEvents(w.team, w.runId);
    expect(second).toMatchObject({
      base_sha256: base,
      based_on_proposal_id: first?.proposal_id,
      content: EDITED.replace("<li>Dresden</li>", "<li>Dresden</li>\n<li>Nuremberg</li>"),
    });
  });

  it("needs an existing file and a change", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "market.html", PAGE);
    const fresh = await allowed(sb, w, "call-1", {
      path: "new.html",
      edits: [{ old: "a", new: "b" }],
      summary: "x",
    });
    expect(errorCode(fresh)).toBe("not_found");
    const same = await allowed(sb, w, "call-2", {
      path: "market.html",
      edits: [{ old: "Markets", new: "Markets" }],
      summary: "x",
    });
    expect(errorCode(same)).toBe("not_allowed");
    expect(await proposalEvents(w.team, w.runId)).toEqual([]);
  });

  it("is checked against the allowed call: other edits are refused", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "market.html", PAGE);
    const input = { path: "market.html", edits: EDITS, summary: "x" };
    expect((await check(sb, w, "call-1", input)).decision).toBe("allow");
    const other = { ...input, edits: [{ old: "Vienna", new: "Graz" }] };
    expect(errorCode(await propose(sb, w, "call-1", other))).toBe("not_allowed");
  });
});

describe("512 KiB proposals (KOBE-943)", () => {
  const MAX = FILE_EDIT_CONTENT_MAX_BYTES;

  it("records a whole-content proposal of exactly 512 KiB, newlines and all", async () => {
    expect(MAX).toBe(512 * 1024);
    const w = await world();
    const sb = await started(w);
    const base = await seed(w, "big.txt", "old\n");
    // Text with a newline every 64 bytes: the frame and the event are larger than the content.
    const content = `${"x".repeat(63)}\n`.repeat(MAX / 64);
    const input = { path: "/workspace/big.txt", content, summary: "Rewrites the file" };
    const result = await allowed(sb, w, "call-big", input);
    expect(result).toMatchObject({ ok: true, path: "big.txt", base_sha256: base });
    const [event] = await proposalEvents(w.team, w.runId);
    expect(event?.content).toBe(content);
    expect(sb.closed).toBeUndefined();
  });

  it("records an edit-list proposal whose result is exactly 512 KiB, not 1 byte more", async () => {
    const w = await world();
    const sb = await started(w);
    const text = `${"a".repeat(MAX - 2)}\n`;
    const base = await seed(w, "big.md", text);
    const grown = await allowed(sb, w, "call-1", {
      path: "big.md",
      edits: [{ old: "a\n", new: "ab\n" }],
      summary: "Adds a byte",
    });
    expect(grown).toMatchObject({ ok: true, path: "big.md", base_sha256: base });
    const [event] = await proposalEvents(w.team, w.runId);
    expect(Buffer.byteLength(event?.content as string)).toBe(MAX);

    const w2 = await world();
    const sb2 = await started(w2);
    await seed(w2, "big.md", text);
    const over = await allowed(sb2, w2, "call-2", {
      path: "big.md",
      edits: [{ old: "a\n", new: "abc\n" }],
      summary: "Adds two bytes",
    });
    expect(errorCode(over)).toBe("too_large");
    expect((over as { error: { message: string } }).error.message).toBe(
      `The edited file would be larger than ${MAX} bytes, more than a proposal may hold.`,
    );
    expect(await proposalEvents(w2.team, w2.runId)).toEqual([]);
  });

  it("counts a proposal against the run's byte budget (runMaxBytes)", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "notes.md", "old\n");
    const bytes = async () =>
      Number(
        (
          await fx.admin.query<{ b: string }>(
            `SELECT sandbox_bytes AS b FROM runs WHERE team_id = $1 AND id = $2`,
            [w.team, w.runId],
          )
        ).rows[0]?.b,
      );
    const before = await bytes();
    const content = "y".repeat(100_000);
    const ok = await allowed(sb, w, "call-1", { path: "notes.md", content, summary: "Grows" });
    expect(ok).toMatchObject({ ok: true });
    expect((await bytes()) - before).toBeGreaterThan(content.length);
    // Leave less room than the next proposal needs: refused, nothing recorded, budget unchanged.
    await fx.admin.query(`UPDATE runs SET sandbox_bytes = $3 WHERE team_id = $1 AND id = $2`, [
      w.team,
      w.runId,
      256 * 1024 * 1024 - 50_000,
    ]);
    const over = await allowed(sb, w, "call-2", { path: "notes.md", content, summary: "Again" });
    expect(errorCode(over)).toBe("storage_failed");
    expect(await proposalEvents(w.team, w.runId)).toHaveLength(1);
    expect(await bytes()).toBe(256 * 1024 * 1024 - 50_000);
  });

  it("holds at most 4 proposals in flight per connection; more are refused busy", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "notes.md", "old\n");
    const inputs = Array.from({ length: 6 }, (_, i) => ({
      path: "notes.md",
      content: `v${i}\n`,
      summary: `Version ${i}`,
    }));
    for (const [i, input] of inputs.entries()) await check(sb, w, `call-${i}`, input);
    const ids = inputs.map((input, i) => {
      const request_id = `burst-${i}`;
      sb.send({
        v: 1,
        type: "file.edit_propose",
        request_id,
        run_id: w.runId,
        thread_id: w.threadId,
        tool_call_id: `call-${i}`,
        tool: "propose_file_edit",
        input,
      });
      return request_id;
    });
    const results = await sb.until(() => {
      const got = sb.frames("file.edit_propose_result").filter((r) => ids.includes(r.request_id));
      return got.length === ids.length ? got : undefined;
    }, 10_000);
    const busy = results.filter((r) => errorCode(r) === "storage_failed");
    expect(busy.length).toBe(2);
    expect((busy[0] as { error: { message: string } }).error.message).toMatch(/Too many edits/);
    expect(results.filter((r) => (r as { ok: boolean }).ok)).toHaveLength(4);
  });

  it("lists the newest proposals within a byte budget, and says when older ones were left out", async () => {
    const w = await world();
    const content = `${"z".repeat(1023)}\n`.repeat(FILE_EDIT_CONTENT_MAX_BYTES / 1024);
    const count = Math.ceil(FILE_EDIT_PROPOSALS_MAX_BYTES / FILE_EDIT_CONTENT_MAX_BYTES) + 3;
    for (let i = 0; i < count; i += 1) {
      await appendRunEvents(fx.db, w.team, w.runId, [
        {
          type: "file.edit_proposed",
          payload: {
            tool_call_id: `big-${i}`,
            proposal_id: randomUUID(),
            path: `big-${i}.txt`,
            content,
            summary: `Proposal ${i}`,
          },
        },
      ]);
    }
    const res = await w.owner.browser.get(`/v1/threads/${w.threadId}/file-edit-proposals`);
    expect(res.status).toBe(200);
    const body = fileEditProposalsResponseSchema.parse(res.json);
    const listed = body.proposals.map((p) => p.tool_call_id);
    const bytes = body.proposals.reduce((n, p) => n + JSON.stringify(p).length, 0);
    expect(bytes).toBeLessThanOrEqual(FILE_EDIT_PROPOSALS_MAX_BYTES);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.length).toBeLessThan(count);
    // The newest, oldest first, and the response says older ones were left out.
    expect(listed.at(-1)).toBe(`big-${count - 1}`);
    expect(listed[0]).toBe(`big-${count - listed.length}`);
    expect(body.omitted).toBe(count - listed.length);
  });

  it("refuses 512 KiB + 1 byte as a malformed frame and keeps the connection", async () => {
    const w = await world();
    const sb = await started(w);
    await seed(w, "big.txt", "old\n");
    sb.send({
      v: 1,
      type: "file.edit_propose",
      request_id: "p-over",
      run_id: w.runId,
      thread_id: w.threadId,
      tool_call_id: "call-over",
      tool: "propose_file_edit",
      input: { path: "big.txt", content: "x".repeat(MAX + 1), summary: "Too big" },
    });
    const error = await sb.until(() => sb.frames("error").at(-1), 5000);
    expect(error).toMatchObject({ code: "malformed_frame" });
    expect(sb.frames("file.edit_propose_result")).toEqual([]);
    expect(await proposalEvents(w.team, w.runId)).toEqual([]);
    sb.send({ v: 1, type: "ping", nonce: "still-open" });
    await sb.until(() => sb.frames("pong").find((f) => f.nonce === "still-open"), 3000);
    expect(sb.closed).toBeUndefined();
  });
});

describe("propose_file_edit in a skill eval (KOBE-325, KOBE-464 review)", () => {
  it("is denied by policy and refused on the wire: an eval never reaches the member's files", async () => {
    const owner = await fx.person(`e${randomBytes(2).toString("hex")}`);
    const team = await fx.team(`fe-${randomBytes(3).toString("hex")}`, owner);
    const threadId = randomUUID();
    await fx.admin.query(
      `INSERT INTO threads (team_id, id, owner_user_id, title, status, skill_eval)
       VALUES ($1, $2, $3, 't', 'running', true)`,
      [team, threadId, owner.id],
    );
    const { rows } = await fx.admin.query<{ id: string }>(
      `INSERT INTO runs (team_id, thread_id, trigger, status, started_at)
       VALUES ($1, $2, 'user', 'running', now()) RETURNING id`,
      [team, threadId],
    );
    const runId = must(rows[0], "run").id;
    const sandboxId = randomUUID();
    const w: World = {
      team,
      owner,
      reader: owner,
      runId,
      threadId,
      sandboxId,
      token: auth.issue({ sandboxId, teamId: team, userId: owner.id, evalThreadId: threadId }),
    };
    const sb = await started(w);
    await seed(w, "private.md", "secret\n");
    const input = { path: "private.md", content: "x\n", summary: "x" };
    const decided = await check(sb, w, "call-1", input);
    expect(decided.decision).toBe("deny");
    expect(JSON.stringify(decided)).toContain("eval_run_isolated");
    expect(errorCode(await propose(sb, w, "call-1", input))).toBe("not_allowed");
    expect(await proposalEvents(team, runId)).toEqual([]);
  });
});
