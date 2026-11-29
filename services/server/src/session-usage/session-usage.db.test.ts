import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import { createFakeKube, type FakeKube } from "../testing/fake-kube.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { SETTINGS } from "../testing/sandbox-fixtures.js";
import { KubeApiError } from "../sandbox/kube.js";
import { createMetricsReader, METRICS_API_VERSION, type MetricsReader } from "./metrics.js";
import { siteSessionReport } from "./report.js";
import { readSiteSessionCounts, readTeamSessions } from "./store.js";
import { readSiteCounts } from "../metrics/site-gauges.js";

// KOBE-851: active sessions on the console homes. The Workspace home lists its awake sandboxes and
// active runs with member, agent, state and CPU/memory, never a thread title; a Team admin never
// sees another Workspace's sessions (route and RLS); the Site home totals per Workspace.

const SECRET_TITLE = "Acquisition of Contoso (confidential)";
const GiB = 2 ** 30;
const CLAIM = {
  alice: "a0000000-0000-4000-8000-00000000000a",
  bob: "b0000000-0000-4000-8000-00000000000b",
  dave: "d0000000-0000-4000-8000-00000000000d",
};

let h: Harness;
let kube: FakeKube;
let owner: TestBrowser;
let alice: TestBrowser; // finance team admin
let dave: TestBrowser; // marketing team admin
let bob: TestBrowser; // finance member
const ids = { owner: "", alice: "", bob: "", dave: "" };
let finance = "";
let marketing = "";
let fresh = "";
/** Namespaces whose PodMetrics list RBAC refuses (no RoleBinding there). */
const REFUSED = new Set(["kaiju-team-fresh", "kaiju-team-locked"]);

async function activate(b: TestBrowser, teamId: string): Promise<void> {
  const res = await b.put("/v1/me/teams/active", { teamId });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  b.team = teamId;
}

async function sandbox(team: string, user: string, claim: string, idleMinutes = 2): Promise<void> {
  await h.admin.query(
    `INSERT INTO sandboxes (team_id, user_id, sandbox_id, state, last_active_at, state_changed_at)
     VALUES ($1, $2, $3, 'running', now() - make_interval(mins => $4), now() - interval '1 hour')`,
    [team, user, claim, idleMinutes],
  );
}

async function run(team: string, user: string, status: string): Promise<void> {
  const t = await h.admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, $3) RETURNING id`,
    [team, user, SECRET_TITLE],
  );
  await h.admin.query(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, input)
     VALUES ($1, $2, 'user', $3::run_status, CASE WHEN $3::text = 'queued' THEN NULL ELSE now() END, 'hi')`,
    [team, t.rows[0]?.id, status],
  );
}

function podMetrics(
  namespace: string,
  name: string,
  claim: string | null,
  cpu: string,
  mem: string,
) {
  kube.seed({
    apiVersion: METRICS_API_VERSION,
    kind: "PodMetrics",
    metadata: {
      name,
      namespace,
      ...(claim ? { labels: { "agents.x-k8s.io/claim-uid": claim } } : {}),
    },
    containers: [{ name: "agent", usage: { cpu, memory: mem } }],
  } as never);
}

beforeAll(async () => {
  kube = createFakeKube();
  const list = kube.list.bind(kube);
  kube.list = async (apiVersion, kind, namespace, labelSelector) => {
    if (kind === "PodMetrics" && namespace && REFUSED.has(namespace)) {
      throw new KubeApiError(403, "pods.metrics.k8s.io is forbidden");
    }
    return list(apiVersion, kind, namespace, labelSelector);
  };
  // Workspaces that woke a sandbox have their namespace; "fresh" never did, "locked" has one
  // but no grant there (an older chart's RBAC).
  for (const ns of ["kaiju-team-finance", "kaiju-team-marketing", "kaiju-team-locked"]) {
    kube.seed({ apiVersion: "v1", kind: "Namespace", metadata: { name: ns } } as never);
  }
  h = await openHarness({}, () => ({
    sessionUsage: {
      metrics: createMetricsReader({ kube, enabled: true, ttlMs: 0 }),
      settings: SETTINGS,
    },
  }));
  ids.owner = await h.createUser("owner@su.test", "owner");
  ids.alice = await h.createUser("alice@su.test");
  ids.bob = await h.createUser("bob@su.test");
  ids.dave = await h.createUser("dave@su.test");
  owner = await h.signIn("owner@su.test");
  alice = await h.signIn("alice@su.test");
  bob = await h.signIn("bob@su.test");
  dave = await h.signIn("dave@su.test");
  const create = async (slug: string, adminUserId: string) => {
    const res = await owner.post("/v1/site/teams", { slug, name: slug, adminUserId });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.team.id as string;
  };
  finance = await create("finance", ids.alice);
  marketing = await create("marketing", ids.dave);
  fresh = await create("fresh", ids.owner);
  await create("locked", ids.owner);
  await activate(alice, finance);
  const invite = await alice.post("/v1/team/invites", { email: "bob@su.test", role: "member" });
  expect(invite.status, JSON.stringify(invite.json)).toBe(202);
  expect((await bob.post(`/v1/me/invites/${finance}/accept`)).status).toBe(200);
  await activate(bob, finance);
  await activate(dave, marketing);

  // finance: alice idle (awake, no run), bob awake and waiting for approval with one more queued.
  await sandbox(finance, ids.alice, CLAIM.alice);
  await sandbox(finance, ids.bob, CLAIM.bob);
  await run(finance, ids.bob, "waiting_approval");
  await run(finance, ids.bob, "queued");
  // marketing: dave running in an awake sandbox.
  await sandbox(marketing, ids.dave, CLAIM.dave);
  await run(marketing, ids.dave, "running");
  podMetrics("kaiju-team-finance", "u-alice", CLAIM.alice, "250m", "1Gi");
  podMetrics("kaiju-team-finance", "u-bob", CLAIM.bob, "500000000n", "2Gi");
  podMetrics("kaiju-team-finance", "warm", null, "5m", "155Mi");
  podMetrics("kaiju-team-marketing", "u-dave", CLAIM.dave, "1", "3Gi");
});

afterAll(async () => {
  await h?.close();
});

beforeEach(async () => {
  await h.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE 'kobe:session-usage:%'`);
});

describe("GET /v1/team/sessions", () => {
  it("lists the Workspace's sessions with member, agent, state and usage vs limits and quota", async () => {
    const res = await alice.get("/v1/team/sessions");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = res.json;
    expect(body.metrics).toEqual({ available: true });
    expect(body.sandboxLimit).toEqual({ cpuCores: 2, memoryBytes: 4 * GiB });
    expect(body.sessions).toMatchObject([
      {
        member: { id: ids.bob, name: "bob" },
        agents: ["Default agent"],
        state: "waiting_approval",
        sandbox: "awake",
        hibernatesAt: null,
        usage: { cpuCores: 0.5, memoryBytes: 2 * GiB },
      },
      {
        member: { id: ids.alice },
        agents: [],
        state: "idle",
        sandbox: "awake",
        usage: { cpuCores: 0.25, memoryBytes: 1 * GiB },
      },
    ]);
    // Idle for 2 of the 15 minutes: hibernates in about 13.
    const left = Date.parse(body.sessions[1].hibernatesAt) - Date.now();
    expect(left).toBeGreaterThan(12 * 60_000);
    expect(left).toBeLessThan(14 * 60_000);
    expect(body.totals).toEqual({
      sessions: 2,
      awakeSandboxes: 2,
      activeRuns: 2,
      usage: { cpuCores: 0.755, memoryBytes: 3 * GiB + 155 * 2 ** 20 },
      quota: { cpuCores: 40, memoryBytes: 80 * GiB },
    });
  });

  it("never shows a thread title or another Workspace's member", async () => {
    const text = JSON.stringify((await alice.get("/v1/team/sessions")).json);
    expect(text).not.toContain(SECRET_TITLE);
    expect(text).not.toContain("title");
    expect(text).not.toContain(ids.dave);
  });

  it("is for Team admins of the active Workspace only", async () => {
    expect((await bob.get("/v1/team/sessions")).status).toBe(403);
    // alice is no member of marketing: asking for it by header is refused (not her team).
    const asMarketing = await alice.get("/v1/team/sessions", { "x-kaiju-team": marketing });
    expect(asMarketing.status).toBe(409);
    expect(JSON.stringify(asMarketing.json)).not.toContain(ids.dave);
    const daves = (await dave.get("/v1/team/sessions")).json;
    expect(daves.sessions.map((s: { member: { id: string } }) => s.member.id)).toEqual([ids.dave]);
  });

  it("says 'not available' when the metrics API is missing, never an error", async () => {
    kube.failNext("list", "PodMetrics", 404);
    const res = await alice.get("/v1/team/sessions");
    expect(res.status).toBe(200);
    expect(res.json.metrics).toEqual({ available: false, reason: "no_metrics_api" });
    expect(res.json.sessions).toHaveLength(2);
    expect(res.json.sessions.every((s: { usage: unknown }) => s.usage === null)).toBe(true);
    expect(res.json.totals.usage).toBeNull();
  });

  it("is rate limited per user", async () => {
    for (let i = 0; i < 20; i++) expect((await alice.get("/v1/team/sessions")).status).toBe(200);
    const res = await alice.get("/v1/team/sessions");
    expect(res.status).toBe(429);
    expect(res.json.code).toBe("rate_limited");
    expect(res.headers.get("retry-after")).toBe("30");
  });
});

describe("session reads under RLS", () => {
  it("returns only the Workspace's own rows, even unfiltered", async () => {
    const rows = await readTeamSessions(h.deps.database.db, finance);
    expect(rows.sandboxes.map((s) => s.userId).sort()).toEqual([ids.alice, ids.bob].sort());
    const unfiltered = await withTeam(h.deps.database.db, finance, (tx) =>
      tx.execute<{ team_id: string }>(
        sql`SELECT team_id FROM sandboxes UNION ALL SELECT team_id FROM runs`,
      ),
    );
    expect(new Set(unfiltered.rows.map((r) => r.team_id))).toEqual(new Set([finance]));
  });
});

describe("GET /v1/site/sessions", () => {
  it("the metrics gauges count the same awake sandboxes site-wide (KOBE-854)", async () => {
    const sessions = await readSiteSessionCounts(h.deps.database.db);
    const counts = await readSiteCounts(h.deps.database.db);
    expect(counts.awakeSandboxes).toBe(sessions.reduce((n, t) => n + t.awakeSandboxes, 0));
    expect(counts.awakeSandboxes).toBeGreaterThan(0);
    expect(counts.waitingApprovals).toBeGreaterThanOrEqual(0);
  });

  it("totals per Workspace with node usage, for Site admins only", async () => {
    kube.seed({
      apiVersion: METRICS_API_VERSION,
      kind: "NodeMetrics",
      metadata: { name: "node-a" },
      usage: { cpu: "1500m", memory: "6Gi" },
    } as never);
    kube.seed({
      apiVersion: "v1",
      kind: "Node",
      metadata: { name: "node-a" },
      status: { allocatable: { cpu: "8", memory: "16Gi" } },
    } as never);
    expect((await alice.get("/v1/site/sessions")).status).toBe(403);
    const res = await owner.get("/v1/site/sessions");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.metrics).toEqual({ available: true });
    const bySlug = Object.fromEntries(
      (res.json.workspaces as { slug: string }[]).map((w) => [w.slug, w]),
    );
    expect(bySlug.finance).toMatchObject({
      id: finance,
      name: "finance",
      awakeSandboxes: 2,
      activeRuns: 2,
      usage: { cpuCores: 0.755 },
      quota: { cpuCores: 40, memoryBytes: 80 * GiB },
    });
    expect(bySlug.marketing).toMatchObject({
      awakeSandboxes: 1,
      activeRuns: 1,
      usage: { cpuCores: 1, memoryBytes: 3 * GiB },
    });
    expect(res.json.nodes).toEqual({
      metrics: { available: true },
      items: [
        {
          name: "node-a",
          cpuCores: 1.5,
          memoryBytes: 6 * GiB,
          cpuAllocatableCores: 8,
          memoryAllocatableBytes: 16 * GiB,
        },
      ],
    });
    expect(JSON.stringify(res.json)).not.toContain(SECRET_TITLE);
  });

  it("counts a Workspace without a namespace as no usage, and one refused Workspace marks only its row (review M1)", async () => {
    const res = await owner.get("/v1/site/sessions");
    expect(res.status).toBe(200);
    const bySlug = Object.fromEntries(
      (res.json.workspaces as { slug: string }[]).map((w) => [w.slug, w]),
    );
    expect(bySlug.fresh).toMatchObject({
      awakeSandboxes: 0,
      activeRuns: 0,
      usage: { cpuCores: 0, memoryBytes: 0 },
    });
    expect(bySlug.locked).toMatchObject({ usage: null });
    // No Site-wide "upgrade the chart" notice for one Workspace's state.
    expect(res.json.metrics).toEqual({ available: true });
    // Its own Workspace home: nothing running, and no "not available" notice.
    await activate(owner, fresh);
    const home = await owner.get("/v1/team/sessions");
    expect(home.status).toBe(200);
    expect(home.json.metrics).toEqual({ available: true });
    expect(home.json.sessions).toEqual([]);
    expect(home.json.totals.usage).toEqual({ cpuCores: 0, memoryBytes: 0 });
  });

  it("answers within its budget when the metrics API hangs (review L1)", async () => {
    const hung: MetricsReader = {
      pods: () => new Promise(() => undefined),
      nodes: () => new Promise(() => undefined),
      nodeStatus: () => new Promise(() => undefined),
    };
    const started = Date.now();
    const report = await siteSessionReport(
      h.deps.database.db,
      { metrics: hung, settings: SETTINGS },
      new Date(),
      300,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(report.metrics).toEqual({ available: false, reason: "error" });
    expect(report.workspaces.every((w) => w.usage === null)).toBe(true);
    expect(report.nodes.metrics).toEqual({ available: false, reason: "error" });
  });
});
