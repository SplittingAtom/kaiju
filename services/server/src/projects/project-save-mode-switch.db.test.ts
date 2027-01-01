import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import {
  CAPABILITY_WORKSPACE_SYNC_NOW,
  CAPABILITY_WORKSPACE_SYNC_PROJECT,
} from "@kaiju/protocol/sandbox-wire";
import { lockWorkspace } from "../workspace-sync/store.js";
import { FakeSandbox, isFake, sandboxListener } from "../testing/fake-sandbox.js";
import {
  audits,
  auth,
  call,
  fx,
  projectUpload,
  push,
  rows,
  sha,
  world,
  type World,
} from "../testing/project-commits-fixture.js";
import { confirmCheckouts } from "./unsynced-copies.js";

/**
 * KOBE-1201 (SV5): switching to saving directly ends the working copies, and a sandbox then takes
 * the folder back to the head. So the switch asks every holder's sandbox to sync first and is
 * refused for anyone whose edits it cannot rule out; and it holds against a push or a checkout at
 * the same time.
 */
let listener: Awaited<ReturnType<typeof sandboxListener>>;
const sandboxes: FakeSandbox[] = [];
const BOTH = [CAPABILITY_WORKSPACE_SYNC_NOW, CAPABILITY_WORKSPACE_SYNC_PROJECT];

beforeAll(async () => {
  listener = await sandboxListener(fx.replica(0).deps, auth);
});
afterAll(async () => {
  for (const s of sandboxes) s.close();
  await listener.close();
});

const url = (w: World) => `/v1/projects/${w.project.id}`;
const toDirect = (w: World) => w.as.alice.patch(url(w), { save_mode: "direct" });
const modeOf = async (w: World) => (await w.as.alice.get(url(w))).json.save_mode as string;
const checkout = (w: World) => w.as.bob.post(`${url(w)}/checkout`, {});

/** A project with one file that bob has checked out, without changes. */
async function held(): Promise<World & { token: string; sandboxId: string }> {
  const w = await world();
  await projectUpload(w.as.alice, w.project.id, "a.md", "head");
  expect((await checkout(w)).status).toBe(200);
  const sandboxId = randomUUID();
  const token = auth.issue({ sandboxId, teamId: w.team, userId: w.people.bob.id });
  return { ...w, token, sandboxId };
}

/** Bob's `sandboxes` row: `proven` is the agent's shutdown proof (KOBE-733). */
async function sandboxRow(w: World, state: "running" | "hibernated", proven = false) {
  await fx.admin.query(
    `INSERT INTO sandboxes (team_id, user_id, sandbox_id, state, volume_synced_at)
     VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN now() END)
     ON CONFLICT (team_id, user_id) DO UPDATE
       SET sandbox_id = EXCLUDED.sandbox_id, state = EXCLUDED.state,
           volume_synced_at = EXCLUDED.volume_synced_at`,
    [w.team, w.people.bob.id, randomUUID(), state, proven],
  );
}

async function connected(w: { token: string; sandboxId: string }, capabilities = BOTH) {
  const sb = await FakeSandbox.connect(listener.url, w.token);
  if (!isFake(sb)) throw new Error(`upgrade refused: ${sb.status}`);
  sandboxes.push(sb);
  sb.hello(w.sandboxId, [], undefined, capabilities);
  await sb.ready();
  return sb;
}

/** Answers a sync ask with `ok`, after `before` (what the sandbox pushes first). */
function answering(sb: FakeSandbox, ok: boolean, before: () => Promise<unknown> = async () => {}) {
  sb.respond = (frame) => {
    if (frame.type !== "workspace.sync_now") return undefined;
    void before().then(() =>
      sb.send({ v: 1, type: "workspace.synced", request_id: frame.request_id, ok }),
    );
    return null;
  };
}

async function expectUnsynced(w: World) {
  const res = await toDirect(w);
  expect([res.status, res.json.code], JSON.stringify(res.json)).toEqual([409, "unsynced_work"]);
  expect(res.json.user_ids).toEqual([w.people.bob.id]);
  const { rows: bob } = await fx.admin.query<{ name: string }>(
    `SELECT name FROM users WHERE id = $1`,
    [w.people.bob.id],
  );
  expect(res.json.message).toContain(bob[0]?.name);
  expect(await modeOf(w)).toBe("review");
  expect((await w.as.bob.get(`${url(w)}/checkout`)).status).toBe(200);
}

describe("edits still in a sandbox (ac-6)", () => {
  it("an edit not pushed yet is pushed on request and refuses the switch", async () => {
    const w = await held();
    await sandboxRow(w, "running");
    const sb = await connected(w);
    answering(sb, true, () => push(w.token, `projects/${w.project.slug}/b.md`, "only here"));
    const res = await toDirect(w);
    expect([res.status, res.json.code]).toEqual([409, "uncommitted_work"]);
    expect(res.json.user_ids).toEqual([w.people.bob.id]);
    expect(sb.frames("workspace.sync_now")).toEqual([
      expect.objectContaining({ project_id: w.project.id }),
    ]);
    expect((await rows(w.team, w.people.bob.id, w.project.slug)).has("b.md")).toBe(true);
    expect(await modeOf(w)).toBe("review");
  });

  it("a sandbox that confirms it holds nothing more lets the switch through", async () => {
    const w = await held();
    await sandboxRow(w, "running");
    answering(await connected(w), true);
    expect((await toDirect(w)).status).toBe(200);
    expect((await w.as.bob.get(`${url(w)}/checkout`)).status).toBe(404);
  });

  it("is refused, naming the member, when the sandbox cannot confirm", async () => {
    const w = await held();
    await sandboxRow(w, "running");
    answering(await connected(w), false);
    await expectUnsynced(w);
  });

  it("never asks an agent that cannot vouch for a project, and is refused", async () => {
    const w = await held();
    await sandboxRow(w, "running");
    const sb = await connected(w, [CAPABILITY_WORKSPACE_SYNC_NOW]);
    await expectUnsynced(w);
    expect(sb.frames("workspace.sync_now")).toEqual([]);
  });

  it("stops waiting for a silent sandbox", async () => {
    const w = await held();
    const sb = await connected(w);
    sb.respond = (frame) => (frame.type === "workspace.sync_now" ? null : undefined);
    const sync = fx.replica(0).deps.sandboxWire.syncWorkspace;
    expect([...(await confirmCheckouts(fx.db, sync, w.team, w.project.id, 100))]).toEqual([]);
  });

  it("asleep or disconnected: refused, unless its shutdown proved nothing was left to push", async () => {
    const w = await held();
    await sandboxRow(w, "running"); // no live connection: lost, or starting
    await expectUnsynced(w);
    await sandboxRow(w, "hibernated");
    await expectUnsynced(w);
    await sandboxRow(w, "hibernated", true);
    expect((await toDirect(w)).status).toBe(200);
  });

  it("is refused while the member's agent is in a run, even after the sandbox confirmed", async () => {
    const w = await held();
    answering(await connected(w), true);
    const runId = await fx.run(w.team, w.people.bob);
    await expectUnsynced(w);
    await fx.admin.query(
      `UPDATE runs SET status = 'completed', ended_at = now() WHERE team_id = $1 AND id = $2`,
      [w.team, runId],
    );
    expect((await toDirect(w)).status).toBe(200);
  });

  it("asks nobody for someone who may not switch", async () => {
    const w = await held();
    const sb = await connected(w);
    expect((await w.as.bob.patch(url(w), { save_mode: "direct" })).status).toBe(403);
    expect(sb.frames("workspace.sync_now")).toEqual([]);
  });
});

describe("the switch against a push and a checkout at the same time (ac-6)", () => {
  /** Resolves once `n` sessions of this database wait for a lock. */
  async function waiting(n: number): Promise<void> {
    await expect
      .poll(
        async () =>
          (
            await fx.admin.query<{ n: number }>(
              `SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l
                 JOIN pg_stat_activity a ON a.pid = l.pid
                WHERE NOT l.granted AND a.datname = current_database()`,
            )
          ).rows[0]?.n,
        { timeout: 5_000, interval: 20 },
      )
      .toBe(n);
  }

  /** Holds bob's workspace lock while `first`, then `second` queue up behind it. */
  async function inOrder<A, B>(
    w: World,
    first: () => Promise<A>,
    second: () => Promise<B>,
  ): Promise<[A, B]> {
    const running = await withTeam(fx.db, w.team, async (tx) => {
      await lockWorkspace(tx, { teamId: w.team, userId: w.people.bob.id });
      const a = first();
      await waiting(1);
      const b = second();
      await waiting(2);
      return { a, b }; // wrapped: awaiting them here would wait for this transaction
    });
    return Promise.all([running.a, running.b]);
  }

  /** Uploads the content (that takes the lock too), and returns the commit of the push alone. */
  async function prepared(w: World & { token: string }) {
    const data = Buffer.from("edit");
    const sha256 = sha(data);
    const put = await call(w.token, "PUT", `/blobs/${sha256}`, undefined, data);
    expect([200, 201]).toContain(put.status);
    return async () => {
      const res = await call(w.token, "POST", "/commit", {
        changes: [
          {
            op: "put",
            path: `projects/${w.project.slug}/b.md`,
            base_rev: null,
            sha256,
            size: data.length,
            mtime_ms: Date.now(),
            executable: false,
          },
        ],
      });
      return ((await res.json()) as { results: unknown[] }).results[0];
    };
  }

  it("a push that lands first is seen: the switch is refused and the edit stays", async () => {
    const w = await held();
    const commitPush = await prepared(w);
    const [pushed, switched] = await inOrder(w, commitPush, () => toDirect(w));
    expect(pushed).toMatchObject({ status: "applied" });
    expect([switched.status, switched.json.code]).toEqual([409, "uncommitted_work"]);
    expect((await rows(w.team, w.people.bob.id, w.project.slug)).has("b.md")).toBe(true);
  });

  it("a push that comes second is refused, not silently dropped", async () => {
    const w = await held();
    const commitPush = await prepared(w);
    const [switched, pushed] = await inOrder(w, () => toDirect(w), commitPush);
    expect(switched.status).toBe(200);
    expect(pushed).toMatchObject({ status: "rejected", code: "read_only" });
  });

  it("a checkout started at the same time never survives in a direct project", async () => {
    for (let i = 0; i < 6; i++) {
      const w = await world();
      const [started, switched] = await Promise.all([checkout(w), toDirect(w)]);
      expect(switched.status, JSON.stringify(switched.json)).toBe(200);
      if (started.status !== 200) {
        expect([started.status, started.json.code]).toEqual([409, "saves_directly"]);
      }
      expect((await w.as.bob.get(`${url(w)}/checkout`)).status).toBe(404);
      // Whichever was first: a checkout that began was ended by the switch, and says so.
      expect(await audits(w.team, "project.checkout_discarded")).toHaveLength(
        started.status === 200 ? 1 : 0,
      );
    }
  });
});
