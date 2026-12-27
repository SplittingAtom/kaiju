import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunFixture } from "../testing/run-fixture.js";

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

interface Sent {
  readonly app: string;
  readonly text: string;
}

/** Every statement any pg client sends while `fn` runs, with its pool's application name. */
async function capture(fn: () => Promise<void>): Promise<Sent[]> {
  const seen: Sent[] = [];
  const original = pg.Client.prototype.query;
  const patched = function (this: pg.Client, ...args: unknown[]) {
    const [first] = args;
    const text =
      typeof first === "string"
        ? first
        : first && typeof first === "object" && "text" in first
          ? String((first as { text: unknown }).text)
          : "";
    const app = (this as unknown as { connectionParameters?: { application_name?: string } })
      .connectionParameters?.application_name;
    seen.push({ app: app ?? "", text: text.replace(/\s+/g, " ").trim() });
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
  pg.Client.prototype.query = patched as typeof original;
  try {
    await fn();
  } finally {
    pg.Client.prototype.query = original;
  }
  return seen;
}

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
    // Read before the run row exists: the read overlaps the send's checks, not the run start.
    expect(index(sent, factsRead)).toBeGreaterThanOrEqual(0);
    expect(index(sent, factsRead)).toBeLessThan(index(sent, runInsert));
    // The kept connection: no new session (its SET statements) on the Site facts pool.
    expect(count(sent, (s) => s.app === "kaiju-server-site-facts" && /^SET /i.test(s.text))).toBe(
      0,
    );
    // Version and connectors in one UPDATE; the thread's runs read once by the promotion.
    const versionUpdate = (s: Sent) => /^update "runs" set "agent_version"/.test(s.text);
    expect(count(sent, versionUpdate)).toBe(1);
    expect(sent.find(versionUpdate)?.text).toMatch(/"mcp_connector_ids" = /);
    expect(count(sent, (s) => /^update "runs" set "mcp_connector_ids"/.test(s.text))).toBe(0);
    const after = sent.slice(index(sent, runInsert));
    expect(
      count(after, (s) => /status IN \('running', 'waiting_approval', 'queued'\)/.test(s.text)),
    ).toBe(1);

    const start = await ws.started(runId);
    expect(start).toMatchObject({ thread_id: threadId, message: "measure me" });
    ws.reply(start, "done");
    await f.until(w.team, runId, "completed");
  });
});
