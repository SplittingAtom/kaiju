import { describe, expect, it } from "vitest";
import { siteApi, type Fetch } from "./site-api.js";
import * as cli from "./workspace-deletion.js";
import { deletionStatus, formatDeletionStatus, resumeDeletion } from "./workspace-deletion.js";

const GOING = "3f2c1b9e-0000-4000-8000-000000000001";
const PENDING = "3f2c1b9e-0000-4000-8000-000000000002";
const LIVE = "3f2c1b9e-0000-4000-8000-000000000003";
const GONE = "3f2c1b9e-0000-4000-8000-000000000004";

const TEAMS = {
  teams: [
    { id: GOING, slug: "finance", name: "Finance", state: "deleting" },
    { id: PENDING, slug: "legal", name: "Legal", state: "pending_deletion" },
    { id: LIVE, slug: "eng", name: "Engineering", state: "active" },
    { id: GONE, slug: "deleted-3f2c1b9e00004000800", name: "Old", state: "deleted" },
  ],
};

const progress = (over: Record<string, unknown> = {}) => ({
  startedAt: "2026-11-20T10:00:00.000Z",
  step: "threads",
  waiting: null,
  halted: "failed",
  haltedAt: "2026-11-21T09:00:00.000Z",
  failures: 10,
  nextAttemptAt: null,
  lastError: {
    step: "threads",
    message: "canceling statement due to statement timeout",
    at: "2026-11-21T09:00:00.000Z",
  },
  rows: { memberships: 12, files: 340 },
  kubernetes: null,
  objects: { deleted: 120, kept: 2, keptKeys: ["teams/x/blobs/aa"] },
  settlement: null,
  verification: null,
  ...over,
});

const deletion = (id: string, state: string, over: Record<string, unknown> = {}) => ({
  teamId: id,
  slug: TEAMS.teams.find((t) => t.id === id)?.slug,
  name: TEAMS.teams.find((t) => t.id === id)?.name,
  state,
  rule: "two_admins",
  blockers: [],
  request: null,
  approval: {
    requestedBy: { id: "u1", name: "Ada Admin" },
    requestedAt: "2026-10-20T10:00:00.000Z",
    reason: "The project ended and its data is archived.",
    approvedBy: { id: "u2", name: "Bob Admin" },
    approvedAt: "2026-10-21T10:00:00.000Z",
    selfApproved: false,
    deleteAfter: "2026-11-20T10:00:00.000Z",
    confirmedBy: null,
    confirmedAt: null,
  },
  progress: state === "deleting" ? progress() : null,
  tombstone: null,
  actions: {},
  ...over,
});

function one<T>(list: readonly T[]): T {
  expect(list).toHaveLength(1);
  return list[0] as T;
}

interface Call {
  readonly method: string;
  readonly path: string;
}

/** A fake site: the teams list, one deletion per team, and `/confirm`, recording every call. */
function fakeSite(deletions: Record<string, unknown>, confirm?: () => Response) {
  const calls: Call[] = [];
  const fetch: Fetch = (url, init) => {
    const path = new URL(url).pathname;
    const method = init.method ?? "GET";
    calls.push({ method, path });
    const ok = (body: unknown) =>
      Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    if (method === "GET" && path === "/v1/site/teams") return ok(TEAMS);
    const m = /^\/v1\/site\/teams\/([0-9a-f-]+)\/deletion(\/confirm)?$/.exec(path);
    if (m?.[1] && method === "GET" && !m[2] && deletions[m[1]]) {
      return ok({ deletion: deletions[m[1]] });
    }
    if (m?.[1] && method === "POST" && m[2] && confirm) return Promise.resolve(confirm());
    return Promise.resolve(new Response("{}", { status: 404 }));
  };
  return {
    api: siteApi({ url: "https://kaiju.example.com", sessionToken: "t".repeat(32) }, fetch),
    calls,
  };
}

const ALL = {
  [GOING]: deletion(GOING, "deleting"),
  [PENDING]: deletion(PENDING, "pending_deletion"),
  [GONE]: deletion(GONE, "deleted", {
    approval: null,
    tombstone: { deletedAt: "2026-11-25T10:00:00.000Z", summary: { counts: {} } },
  }),
};

const approvalOf = (id: string) => (ALL as Record<string, { approval: object }>)[id]?.approval;

describe("kaiju workspace deletion-status (KOBE-797, ac-1)", () => {
  it("shows state, step, counts, the halt and the last error of one workspace", async () => {
    const site = fakeSite(ALL);
    const status = one(await deletionStatus(site.api, "finance"));
    expect(status).toEqual({
      teamId: GOING,
      slug: "finance",
      name: "Finance",
      state: "deleting",
      deleteAfter: "2026-11-20T10:00:00.000Z",
      deletedAt: null,
      confirmationNeeded: false,
      step: "threads",
      startedAt: "2026-11-20T10:00:00.000Z",
      waiting: null,
      halted: "failed",
      haltedAt: "2026-11-21T09:00:00.000Z",
      failures: 10,
      nextAttemptAt: null,
      lastError: {
        step: "threads",
        message: "canceling statement due to statement timeout",
        at: "2026-11-21T09:00:00.000Z",
      },
      rows: { memberships: 12, files: 340 },
      objects: { deleted: 120, kept: 2 },
      kubernetes: null,
      verification: null,
    });
    const text = formatDeletionStatus([status]);
    expect(text).toContain("finance");
    expect(text).toContain("state:       deleting");
    expect(text).toContain("step:        threads");
    expect(text).toMatch(/halted:\s+failed .*10 failures/);
    expect(text).toContain("last error:  threads: canceling statement due to statement timeout");
    expect(text).toContain("memberships 12");
    expect(text).toContain("files 340");
    expect(text).toContain("objects:     120 deleted, 2 left");
    expect(text).toContain("kaiju workspace deletion-resume finance");
    // Only what the status needs: no people, no reason, no kept keys.
    for (const hidden of ["Ada Admin", "Bob Admin", "archived", "teams/x/blobs/aa"]) {
      expect(text).not.toContain(hidden);
      expect(JSON.stringify(status)).not.toContain(hidden);
    }
    expect(site.calls).toEqual([
      { method: "GET", path: "/v1/site/teams" },
      { method: "GET", path: `/v1/site/teams/${GOING}/deletion` },
    ]);
  });

  it("finds a workspace by id too (a deleted one's slug is released)", async () => {
    const site = fakeSite(ALL);
    const status = one(await deletionStatus(site.api, GONE.toUpperCase()));
    expect(status).toMatchObject({ state: "deleted", deletedAt: "2026-11-25T10:00:00.000Z" });
    expect(formatDeletionStatus([status])).toContain("deleted:     2026-11-25T10:00:00.000Z");
  });

  it("without a slug lists the deletions in progress; deleted ones only with --all", async () => {
    const site = fakeSite(ALL);
    const list = await deletionStatus(site.api);
    expect(list.map((s) => [s.slug, s.state])).toEqual([
      ["finance", "deleting"],
      ["legal", "pending_deletion"],
    ]);
    expect(site.calls.some((c) => c.path.includes(LIVE) || c.path.includes(GONE))).toBe(false);
    const all = await deletionStatus(site.api, undefined, { all: true });
    expect(all.map((s) => s.state)).toEqual(["deleting", "pending_deletion", "deleted"]);
    expect(formatDeletionStatus([])).toMatch(
      /No workspace deletion is requested, pending or running/,
    );
  });

  it("shows a stuck namespace and a failed nothing-left check", async () => {
    const site = fakeSite({
      [GOING]: deletion(GOING, "deleting", {
        progress: progress({
          step: "kubernetes",
          halted: null,
          haltedAt: null,
          failures: 0,
          lastError: null,
          kubernetes: {
            namespace: "kaiju-team-finance",
            stuckSince: "2026-11-21T10:30:00.000Z",
            remaining: ["NamespaceContentRemaining: Some resources are remaining: pods. has 1"],
            finalizers: ["kubernetes"],
          },
          verification: {
            failedCheck: "table:threads",
            attempts: 2,
            at: "2026-11-21T11:00:00.000Z",
          },
        }),
      }),
    });
    const status = one(await deletionStatus(site.api, "finance"));
    const text = formatDeletionStatus([status]);
    expect(text).toContain(
      "namespace:   kaiju-team-finance Terminating since 2026-11-21T10:30:00.000Z",
    );
    expect(text).toContain("NamespaceContentRemaining");
    expect(text).toContain("finalizers: kubernetes");
    expect(text).toContain("check:       table:threads failed (2 attempts)");
    expect(text).not.toContain("deletion-resume");
  });

  it("lists an active workspace with a request waiting for approval", async () => {
    const calls: string[] = [];
    const api = siteApi(
      { url: "https://kaiju.example.com", sessionToken: "t".repeat(32) },
      (url) => {
        const path = new URL(url).pathname;
        calls.push(path);
        const body =
          path === "/v1/site/teams"
            ? {
                teams: [
                  { id: LIVE, slug: "eng", name: "Eng", state: "active", deletionRequested: true },
                ],
              }
            : { deletion: deletion(LIVE, "active", { approval: null }) };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      },
    );
    expect((await deletionStatus(api)).map((s) => s.slug)).toEqual(["eng"]);
  });

  it("strips control characters from server text in the terminal output (review I2)", async () => {
    const site = fakeSite({
      [GOING]: deletion(GOING, "deleting", {
        name: "Fin\u001b[2Jance",
        progress: progress({
          lastError: {
            step: "threads",
            message: "bad\u0007\u009bthing",
            at: "2026-11-21T09:00:00.000Z",
          },
        }),
      }),
    });
    const text = formatDeletionStatus(await deletionStatus(site.api, "finance"));
    expect(text).toContain("Fin[2Jance");
    expect(text).toContain("threads: badthing");
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  });

  it("names an unknown workspace", async () => {
    const site = fakeSite(ALL);
    await expect(deletionStatus(site.api, "nope")).rejects.toThrow(/No workspace "nope"/);
  });
});

describe("kaiju workspace deletion-resume (ac-1)", () => {
  it("confirms a halted deletion through the API's /confirm, as the signed-in Site admin", async () => {
    const resumed = deletion(GOING, "deleting", {
      approval: { ...approvalOf(GOING), confirmedBy: { id: "u2", name: "Bob" } },
    });
    const site = fakeSite(
      ALL,
      () => new Response(JSON.stringify({ deletion: resumed }), { status: 200 }),
    );
    const status = await resumeDeletion(site.api, "finance");
    expect(status.slug).toBe("finance");
    expect(site.calls).toEqual([
      { method: "GET", path: "/v1/site/teams" },
      { method: "GET", path: `/v1/site/teams/${GOING}/deletion` },
      { method: "POST", path: `/v1/site/teams/${GOING}/deletion/confirm` },
    ]);
  });

  it("confirms again after a released legal hold during the grace period", async () => {
    const pending = deletion(PENDING, "pending_deletion", {
      approval: { ...approvalOf(GOING), confirmationNeeded: true },
    });
    const site = fakeSite(
      { [PENDING]: pending },
      () => new Response(JSON.stringify({ deletion: pending }), { status: 200 }),
    );
    await resumeDeletion(site.api, "legal");
    expect(site.calls.at(-1)).toEqual({
      method: "POST",
      path: `/v1/site/teams/${PENDING}/deletion/confirm`,
    });
  });

  it("refuses when there is nothing to resume, and sends nothing", async () => {
    const running = deletion(GOING, "deleting", {
      progress: progress({ halted: null, haltedAt: null, failures: 1 }),
    });
    for (const [slug, deletions] of [
      ["finance", { [GOING]: running }],
      ["legal", ALL],
      ["eng", { [LIVE]: deletion(LIVE, "active", { approval: null }) }],
    ] as const) {
      const site = fakeSite(deletions, () => {
        throw new Error("must not confirm");
      });
      await expect(resumeDeletion(site.api, slug)).rejects.toThrow(/nothing to resume/i);
      expect(site.calls.every((c) => c.method === "GET")).toBe(true);
    }
  });

  it("passes the server's refusal on: the approval rule and legal holds stay the guard's", async () => {
    const site = fakeSite(
      ALL,
      () =>
        new Response(
          JSON.stringify({
            code: "not_allowed",
            message: "Only the Site owner can confirm this deletion.",
          }),
          { status: 403 },
        ),
    );
    await expect(resumeDeletion(site.api, "finance")).rejects.toThrow(
      /Only the Site owner can confirm this deletion/,
    );
  });
});

describe("what the CLI cannot do (ac-2)", () => {
  it("exports no way to request, approve, deny, withdraw or cancel a deletion", () => {
    expect(Object.keys(cli).sort()).toEqual([
      "deletionStatus",
      "formatDeletionStatus",
      "resumeDeletion",
    ]);
  });

  it("sends nothing but reads and /confirm, whatever it is asked", async () => {
    const site = fakeSite(
      ALL,
      () => new Response(JSON.stringify({ deletion: ALL[GOING] }), { status: 200 }),
    );
    await deletionStatus(site.api);
    await deletionStatus(site.api, "legal");
    await resumeDeletion(site.api, "finance");
    await resumeDeletion(site.api, "legal").catch(() => undefined);
    const writes = site.calls.filter((c) => c.method !== "GET");
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(w.path).toMatch(/\/deletion\/confirm$/);
  });
});
