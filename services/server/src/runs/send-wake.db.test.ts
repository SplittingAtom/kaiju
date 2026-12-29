import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import type { SiteCredentialFact } from "../connectors/site-credential-store.js";
import { captureStatements, type SentStatement } from "../testing/capture-statements.js";
import { RunFixture } from "../testing/run-fixture.js";
import { promoteInTx } from "./lifecycle.js";
import type { RunAgentResolver } from "./seams.js";
import { withSiteCredentialFacts } from "./site-facts.js";
import { insertQueuedRun } from "./store.js";

/**
 * KOBE-1152: the run start of a send (its `wake` step, `promoteInTx`) against a real Postgres, by
 * the statements it sends: the sender's Site credential facts are read on their own pool before
 * the run is even inserted, never under the thread lock, and the start writes the run's version
 * and connectors in one statement and reads the thread's runs once.
 */
const f = new RunFixture();

beforeAll(async () => {
  await f.setup();
});

afterAll(async () => {
  await f.teardown();
});

type Sent = SentStatement;
const capture = captureStatements;

const index = (sent: readonly Sent[], match: (s: Sent) => boolean) => sent.findIndex(match);
const count = (sent: readonly Sent[], match: (s: Sent) => boolean) => sent.filter(match).length;

describe("a send's run start (KOBE-1152)", () => {
  it("reads the Site facts ahead of the transaction and starts the run in fewer statements", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    // Warm-up: the Site facts pool keeps its connection from here on (SITE_FACTS_POOL_MIN).
    const warm = await f.message(w.owner, await f.thread(w.owner), "warm up", 1);
    ws.reply(await ws.started(warm), "ok");
    await f.until(w.team, warm, "completed");

    const threadId = await f.thread(w.owner);
    let runId = "";
    const sent = await capture(async () => {
      const res = await f.send(w.owner, threadId, "measure me", 1);
      expect(res.status).toBe(201);
      runId = res.json.run_id as string;
    });
    const factsRead = (s: Sent) => /from "member_connector_credentials"/.test(s.text);
    const runInsert = (s: Sent) => /^INSERT INTO runs\b/.test(s.text);
    expect(count(sent, factsRead)).toBe(1);
    expect(sent.find(factsRead)?.app).toBe("kaiju-server-site-facts");
    // Started at the lock, it overlaps the send's transaction: on its own pool it is sent while
    // that transaction still runs (before its COMMIT), not after it. Where among the
    // transaction's statements it lands depends on the other pool's checkout (it was once just
    // after the run insert), so the commit is the deterministic bound.
    const inserted = index(sent, runInsert);
    const sendApp = sent[inserted]?.app;
    const commit = sent.findIndex(
      (s, i) => i > inserted && s.app === sendApp && /^COMMIT\b/i.test(s.text),
    );
    expect(inserted).toBeGreaterThanOrEqual(0);
    expect(commit).toBeGreaterThan(inserted);
    expect(index(sent, factsRead)).toBeGreaterThanOrEqual(0);
    expect(index(sent, factsRead)).toBeLessThan(commit);
    // The kept connection: no new session (its SET statements) on the Site facts pool.
    expect(count(sent, (s) => s.app === "kaiju-server-site-facts" && /^SET /i.test(s.text))).toBe(
      0,
    );
    // Version and connectors in one UPDATE (since KOBE-1154 the status UPDATE itself); the
    // thread's runs read once by the promotion.
    const startUpdate = (s: Sent) => /^UPDATE runs SET status = .* agent_version = /.test(s.text);
    expect(count(sent, startUpdate)).toBe(1);
    expect(sent.find(startUpdate)?.text).toMatch(/mcp_connector_ids = /);
    expect(
      count(sent, (s) => /^update "runs" set "(agent_version|mcp_connector_ids)"/.test(s.text)),
    ).toBe(0);
    const after = sent.slice(index(sent, runInsert));
    expect(
      count(after, (s) => /status IN \('running', 'waiting_approval', 'queued'\)/.test(s.text)),
    ).toBe(1);

    const start = await ws.started(runId);
    expect(start).toMatchObject({ thread_id: threadId, message: "measure me" });
    ws.reply(start, "done");
    await f.until(w.team, runId, "completed");
  });

  it("reads no facts ahead for a send that only queues behind the active run", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    const threadId = await f.thread(w.owner);
    const first = await f.message(w.owner, threadId, "first", 1);
    const start = await ws.started(first);
    const sent = await capture(async () => {
      const res = await f.send(w.owner, threadId, "behind it", 1);
      expect(res.status).toBe(201);
      expect(res.json.queued).toBe(true);
    });
    expect(count(sent, (s) => /from "member_connector_credentials"/.test(s.text))).toBe(0);
    ws.reply(start, "done");
    await f.until(w.team, first, "completed");
  });

  it("reads the owner's facts under the lock when the early read is someone else's", async () => {
    const w = await f.world(1);
    const other = w.others[0];
    if (!other) throw new Error("no second member");
    const threadId = await f.thread(w.owner);
    const fact = (connectorId: string): SiteCredentialFact => ({
      connectorId,
      kind: "api_key",
      expiresAt: null,
      urlSha256: "x",
    });
    const readFor: string[] = [];
    const seen: unknown[] = [];
    const base: RunAgentResolver = {
      resolve: async (_tx, input) => {
        seen.push(input.siteCredentialFacts);
        return { ok: false, error: { code: "agent_unavailable", message: "" } };
      },
    };
    const agents = withSiteCredentialFacts(base, async (userId) => {
      readFor.push(userId);
      return [fact("owner-read")];
    });
    const rollback = new Error("rollback");
    await withTeam(f.fx.db, w.team, async (tx) => {
      await insertQueuedRun(tx, {
        teamId: w.team,
        threadId,
        trigger: "user",
        approvalMode: "ask-on-write",
        input: "hi",
        parentEntryId: null,
        retryOfRunId: null,
        clientKey: null,
      });
      const promotion = await promoteInTx(tx, agents, w.team, threadId, {
        siteFacts: { userId: other.id, facts: Promise.resolve([fact("someone-else")]) },
      });
      expect(promotion.transitions.map((t) => t.to)).toEqual(["failed"]);
      throw rollback;
    }).catch((err: unknown) => {
      if (err !== rollback) throw err;
    });
    expect(readFor).toEqual([w.owner.id]);
    expect(seen).toEqual([[fact("owner-read")]]);
  });
});
