import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  admin,
  as,
  finance,
  ids,
  newThread,
  addRun,
  endRun,
  useThreadsApp,
} from "./threads.test-helpers.js";

// KOBE-902: Clean up dormant threads (idle list by cutoff, bulk move to Trash).
useThreadsApp();

async function idleFor(threadId: string, days: number): Promise<void> {
  await admin.query(
    `UPDATE threads SET last_activity_at = now() - make_interval(days => $2) WHERE id = $1`,
    [threadId, days],
  );
}

async function oldThread(who: "bob" | "alice", title: string, days = 120): Promise<string> {
  const id = await newThread(as[who], { title });
  await idleFor(id, days);
  return id;
}

async function idleIds(query: string, who: "bob" | "alice" = "bob"): Promise<string[]> {
  const res = await as[who].get(`/v1/threads/idle?${query}`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as { threads: { thread_id: string }[] }).threads.map((t) => t.thread_id);
}

async function bulkAudits(): Promise<unknown[]> {
  const { rows } = await admin.query(
    `SELECT target FROM audit_log WHERE team_id = $1 AND action = 'thread.bulk_trashed' ORDER BY seq`,
    [finance],
  );
  return rows.map((r) => r.target);
}

async function deletedAt(threadId: string): Promise<Date | null> {
  const { rows } = await admin.query(`SELECT deleted_at FROM threads WHERE id = $1`, [threadId]);
  return rows[0]?.deleted_at ?? null;
}

describe("idle threads (GET /v1/threads/idle)", () => {
  it("lists the caller's own idle threads in Current, oldest first, without pinned, busy or trashed ones", async () => {
    const oldest = await oldThread("bob", "oldest", 400);
    const old = await oldThread("bob", "old", 120);
    const recent = await oldThread("bob", "recent", 10);
    const pinned = await oldThread("bob", "pinned");
    expect((await as.bob.post(`/v1/threads/${pinned}/pin`)).status).toBe(200);
    await idleFor(pinned, 120);
    const busy = await oldThread("bob", "busy");
    const run = await addRun(finance, busy, "waiting_approval");
    await idleFor(busy, 120);
    const trashed = await oldThread("bob", "trashed");
    expect((await as.bob.delete(`/v1/threads/${trashed}`)).status).toBe(200);
    const archived = await oldThread("bob", "archived");
    expect((await as.bob.post(`/v1/threads/${archived}/archive`)).status).toBe(200);
    const alices = await oldThread("alice", "alice's");
    expect(
      (await as.alice.post(`/v1/threads/${alices}/share`, { visibility: "team" })).status,
    ).toBe(200);

    const current = await idleIds("idle_days=90&place=current");
    expect(current).toContain(oldest);
    expect(current).toContain(old);
    expect(current.indexOf(oldest)).toBeLessThan(current.indexOf(old));
    for (const id of [recent, pinned, busy, trashed, archived, alices]) {
      expect(current).not.toContain(id);
    }
    expect(await idleIds("idle_days=365&place=current")).toContain(oldest);
    expect(await idleIds("idle_days=365&place=current")).not.toContain(old);

    // The toggle takes pinned ones in; Archived is its own place.
    expect(await idleIds("idle_days=90&place=current&include_pinned=true")).toContain(pinned);
    const inArchived = await idleIds("idle_days=90&place=archived");
    expect(inArchived).toContain(archived);
    expect(inArchived).not.toContain(old);

    // The run ends: the thread matches again.
    await endRun(finance, run);
    expect(await idleIds("idle_days=90&place=current")).toContain(busy);
  });

  it("lists a folder's own idle threads only, never another member's", async () => {
    const folder = await as.bob.post("/v1/thread-folders", { name: "Cleanup folder" });
    expect(folder.status, JSON.stringify(folder.json)).toBe(201);
    const folderId = (folder.json as { id: string }).id;
    const mine = await oldThread("bob", "filed");
    expect((await as.bob.post(`/v1/threads/${mine}/file`, { folder_id: folderId })).status).toBe(
      200,
    );
    await idleFor(mine, 120);
    const theirs = await oldThread("alice", "theirs filed");
    expect(
      (await as.alice.post(`/v1/threads/${theirs}/share`, { visibility: "team" })).status,
    ).toBe(200);
    expect(
      (await as.alice.post(`/v1/threads/${theirs}/file`, { folder_id: folderId })).status,
    ).toBe(200);
    await idleFor(theirs, 120);

    expect(await idleIds(`idle_days=30&place=${folderId}`)).toEqual([mine]);
    expect(await idleIds("idle_days=30&place=current")).not.toContain(mine);
    expect(await idleIds(`idle_days=30&place=${folderId}`, "alice")).toEqual([theirs]);
  });

  it("pages with a cursor and validates its query", async () => {
    for (let i = 0; i < 3; i += 1) await oldThread("alice", `page ${i}`, 900 + i);
    const first = await as.alice.get("/v1/threads/idle?idle_days=800&place=current&limit=2");
    expect(first.status).toBe(200);
    const page = first.json as { threads: { thread_id: string }[]; next_cursor: string | null };
    expect(page.threads).toHaveLength(2);
    expect(page.next_cursor).not.toBeNull();
    const second = await as.alice.get(
      `/v1/threads/idle?idle_days=800&place=current&limit=2&cursor=${encodeURIComponent(page.next_cursor ?? "")}`,
    );
    const rest = second.json as { threads: { thread_id: string }[]; next_cursor: string | null };
    expect(rest.threads).toHaveLength(1);
    expect(rest.next_cursor).toBeNull();
    expect(rest.threads[0]?.thread_id).not.toBe(page.threads[0]?.thread_id);

    for (const bad of [
      "place=current",
      "idle_days=0&place=current",
      "idle_days=4000&place=current",
      "idle_days=30",
      "idle_days=30&place=elsewhere",
      "idle_days=30&place=current&limit=501",
      "idle_days=30&place=current&extra=1",
    ]) {
      expect((await as.bob.get(`/v1/threads/idle?${bad}`)).status, bad).toBe(400);
    }
    expect(
      (await as.bob.get("/v1/threads/idle?idle_days=30&place=current&cursor=nope")).status,
    ).toBe(400);
  });
});

describe("bulk move to Trash (POST /v1/threads/trash)", () => {
  it("moves the caller's own threads, skips the rest, audits once and is idempotent", async () => {
    const a = await oldThread("bob", "bulk a");
    const b = await oldThread("bob", "bulk b");
    const busy = await oldThread("bob", "bulk busy");
    const run = await addRun(finance, busy, "running");
    const alices = await oldThread("alice", "bulk alice's");
    expect(
      (await as.alice.post(`/v1/threads/${alices}/share`, { visibility: "team" })).status,
    ).toBe(200);
    const alicesPrivate = await oldThread("alice", "bulk alice's private");
    const unknown = randomUUID();
    const before = (await bulkAudits()).length;

    const res = await as.bob.post("/v1/threads/trash", {
      thread_ids: [a, b, busy, alices, alicesPrivate, unknown, a.toUpperCase()],
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const body = res.json as {
      trashed: string[];
      skipped: { thread_id: string; reason: string }[];
    };
    expect([...body.trashed].sort()).toEqual([a, b].sort());
    expect(body.skipped).toEqual(
      expect.arrayContaining([
        { thread_id: busy, reason: "thread_busy" },
        { thread_id: alices, reason: "read_only" },
        { thread_id: alicesPrivate, reason: "thread_not_found" },
        { thread_id: unknown, reason: "thread_not_found" },
      ]),
    );
    expect(body.skipped).toHaveLength(4);

    // Another member's threads are untouched; the busy one stays.
    expect(await deletedAt(alices)).toBeNull();
    expect(await deletedAt(alicesPrivate)).toBeNull();
    expect(await deletedAt(busy)).toBeNull();
    expect(await deletedAt(a)).not.toBeNull();

    const audits = await bulkAudits();
    expect(audits.slice(before)).toEqual([{ count: 2, threadIds: expect.arrayContaining([a, b]) }]);
    const { rows: single } = await admin.query(
      `SELECT 1 FROM audit_log WHERE action = 'thread.trashed' AND target->>'threadId' = ANY($1)`,
      [[a, b]],
    );
    expect(single).toEqual([]);

    // A retry answers the same and records nothing new.
    const again = await as.bob.post("/v1/threads/trash", { thread_ids: [a, b] });
    expect(again.status).toBe(200);
    expect([...(again.json as { trashed: string[] }).trashed].sort()).toEqual([a, b].sort());
    expect((await bulkAudits()).length).toBe(before + 1);

    // They are in Trash as after Delete, and restore as usual.
    const trash = await as.bob.get("/v1/threads/trash?limit=100");
    const inTrash = (trash.json as { threads: { thread_id: string }[] }).threads.map(
      (t) => t.thread_id,
    );
    expect(inTrash).toEqual(expect.arrayContaining([a, b]));
    expect((await as.bob.post(`/v1/threads/${a}/restore`)).status).toBe(200);
    expect(await deletedAt(a)).toBeNull();
    await endRun(finance, run);
  });

  it("validates the body: 1 to 500 thread ids", async () => {
    const tooMany = Array.from({ length: 501 }, () => randomUUID());
    for (const bad of [
      {},
      { thread_ids: [] },
      { thread_ids: ["not-a-uuid"] },
      { thread_ids: tooMany },
      { thread_ids: [randomUUID()], extra: true },
    ]) {
      expect((await as.bob.post("/v1/threads/trash", bad)).status).toBe(400);
    }
    const ok = await as.bob.post("/v1/threads/trash", {
      thread_ids: Array.from({ length: 500 }, () => randomUUID()),
    });
    expect(ok.status).toBe(200);
    expect((ok.json as { skipped: unknown[] }).skipped).toHaveLength(500);
  });

  it("needs X-Kaiju-Team like every change", async () => {
    const id = await oldThread("bob", "header");
    const saved = as.bob.team;
    as.bob.team = undefined;
    try {
      const res = await as.bob.post("/v1/threads/trash", { thread_ids: [id] });
      expect(res.status).toBe(400);
    } finally {
      as.bob.team = saved;
    }
    expect(await deletedAt(id)).toBeNull();
    expect(ids.bob).not.toBe("");
  });
});
