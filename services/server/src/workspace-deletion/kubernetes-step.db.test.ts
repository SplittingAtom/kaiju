import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { metrics } from "@kaiju/telemetry";
import { LABEL_TEAM_ID, LABEL_TEAM_NAMESPACE } from "../sandbox/constants.js";
import { createFakeKube, type FakeKube } from "../testing/fake-kube.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { runDeletionPass, type DeletionJobDeps } from "./deletion-job.js";
import { kubernetesStep, NAMESPACE_STUCK_MS } from "./kubernetes.js";
import { parseProgress } from "./progress.js";

/**
 * KOBE-795 (DW-8, spec delete-workspace §5.9): the `kubernetes` step as the deletion job runs it
 * (DW-6 hook), against a fake Kubernetes API: the Workspace's namespace is deleted (label checked),
 * polled until gone, reported once when stuck, and a Workspace with no namespace passes through.
 * Workspaces here have no rows, so the table steps pass in one batch each.
 */
let h: Harness;
let adminId = "";

async function asReplica(text: string, params: unknown[] = []): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

/** An empty Workspace past its grace period; returns id and slug. */
async function dueWorkspace(name: string): Promise<{ id: string; slug: string }> {
  const id = randomUUID();
  const slug = `k8-${id.slice(0, 8)}`;
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $3)`, [id, slug, name]);
  await asReplica(
    `UPDATE teams SET state = 'pending_deletion', deletion_requested_by = $2,
            deletion_requested_at = now() - interval '31 days', deletion_reason = 'probe reason',
            deletion_rule = 'two_admins', deletion_approved_by = $2, deletion_self_approved = true,
            deletion_approved_at = now() - interval '30 days', delete_after = now() - interval '1 minute'
      WHERE id = $1`,
    [id, adminId],
  );
  return { id, slug };
}

function seedNamespace(kube: FakeKube, slug: string, teamId: string, finalizers?: string[]) {
  const name = `kaiju-team-${slug}`;
  kube.seed({
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      name,
      labels: { [LABEL_TEAM_NAMESPACE]: "true", [LABEL_TEAM_ID]: teamId },
      ...(finalizers ? { finalizers } : {}),
    },
  });
  kube.seed({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "workspace-u-1", namespace: name },
  });
  return name;
}

async function row(id: string) {
  const { rows } = await h.admin.query<{ state: string; deletion_progress: unknown }>(
    `SELECT state, deletion_progress FROM teams WHERE id = $1`,
    [id],
  );
  if (!rows[0]) throw new Error("no team");
  return { state: rows[0].state, progress: parseProgress(rows[0].deletion_progress) };
}

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
let clock = Date.now();

function deps(kube: FakeKube | undefined): DeletionJobDeps {
  const teardown = kube
    ? { kube, prefix: "kaiju-team-" as const, releaseNamespace: "kaiju", log: silent }
    : undefined;
  return {
    db: h.deps.database.db,
    runs: h.deps.runs,
    hibernator: h.deps.teamHibernator,
    log: silent,
    now: () => new Date(clock),
    mail: h.deps,
    laterSteps: {
      "object-storage": async () => ({ done: true }),
      kubernetes: kubernetesStep(h.deps.database.db, teardown, silent),
    },
  };
}

async function placeHold(teamId: string): Promise<void> {
  await asReplica(
    `INSERT INTO legal_holds (id, team_id, reason, status, placed_by, approved_by, approved_at,
                              self_approved)
     VALUES ($1, $2, 'probe hold', 'active', $3, $3, now(), true)`,
    [randomUUID(), teamId, adminId],
  );
}

async function stuckMails(name: string): Promise<string[]> {
  await h.deps.background.idle();
  return h.mailer
    .to("admin@dw8.test")
    .filter((m) =>
      m.subject.includes(`deletion of the ${name} workspace is waiting for Kubernetes`),
    )
    .map((m) => m.text);
}

beforeAll(async () => {
  h = await openHarness();
  adminId = await h.createUser("admin@dw8.test", "admin");
}, 300_000);

afterAll(async () => {
  await h?.close();
});

describe("the workspace deletion's Kubernetes step (KOBE-795)", () => {
  it("deletes the Workspace's namespace and PVCs, polls until it is gone, and leaves another team's alone (ac-2, ac-3)", async () => {
    const going = await dueWorkspace("Going K8s");
    const kube = createFakeKube();
    const ns = seedNamespace(kube, going.slug, going.id, ["kubernetes"]);
    // A live Workspace's namespace, and one under the going slug's sibling name.
    const other = seedNamespace(kube, `${going.slug}x`, randomUUID());
    await runDeletionPass(deps(kube));
    let r = await row(going.id);
    expect(r.state).toBe("deleting");
    expect(r.progress.unit).toBe("step:kubernetes");
    expect(r.progress.kubernetes).toMatchObject({ namespace: ns, stuckAt: null });
    expect(r.progress.kubernetes?.deleteRequestedAt).toBe(new Date(clock).toISOString());
    const deletes = kube.calls.filter((c) => c.verb === "delete");
    expect(deletes).toEqual([
      expect.objectContaining({ kind: "Namespace", name: ns, propagationPolicy: "Foreground" }),
    ]);
    // The admission self-check ran before the delete.
    expect(kube.dryRunDeletes).toEqual([{ apiVersion: "v1", kind: "Namespace", name: "kaiju" }]);

    // Still terminating a minute later: polled, not deleted again.
    clock += 60_000;
    await runDeletionPass(deps(kube));
    expect((await row(going.id)).progress.unit).toBe("step:kubernetes");
    expect(kube.calls.filter((c) => c.verb === "delete")).toHaveLength(1);

    // The namespace controller finishes: the step completes, the job waits at the next one.
    const live = kube.peek({ apiVersion: "v1", kind: "Namespace", name: ns });
    if (!live) throw new Error("namespace missing");
    kube.seed({ ...live, metadata: { ...live.metadata, finalizers: [] } });
    await kube.delete({ apiVersion: "v1", kind: "Namespace", name: ns });
    clock += 60_000;
    await runDeletionPass(deps(kube));
    r = await row(going.id);
    expect(r.progress).toMatchObject({ unit: "step:settlement", waiting: "settlement" });
    expect(kube.all("PersistentVolumeClaim").map((p) => p.metadata.namespace)).toEqual([other]);
    expect(kube.peek({ apiVersion: "v1", kind: "Namespace", name: other })).toBeDefined();
  });

  // Review H1: a hold approved after the table steps stops the Kubernetes step too.
  it("halts on a hold that covers the Workspace at the Kubernetes step; namespace and PVCs stay", async () => {
    const going = await dueWorkspace("Held at K8s");
    const kube = createFakeKube();
    const ns = seedNamespace(kube, going.slug, going.id);
    // Let the job reach the Kubernetes step without a client, then hold it there.
    const objectStorage = deps(kube);
    let reached = false;
    await runDeletionPass({
      ...objectStorage,
      laterSteps: {
        ...objectStorage.laterSteps,
        kubernetes: async () => {
          reached = true;
          return { done: false };
        },
      },
    });
    expect(reached).toBe(true);
    await placeHold(going.id);
    clock += 60_000;
    await runDeletionPass(deps(kube));
    const r = await row(going.id);
    expect(r.progress).toMatchObject({ unit: "step:kubernetes", halted: "legal_hold" });
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
    expect(kube.peek({ apiVersion: "v1", kind: "Namespace", name: ns })).toBeDefined();
    expect(kube.all("PersistentVolumeClaim")).toHaveLength(1);
  });

  it("halts when a hold is approved between reading the namespace and deleting it", async () => {
    const going = await dueWorkspace("Held mid-step");
    const kube = createFakeKube();
    const ns = seedNamespace(kube, going.slug, going.id);
    // The hold lands right after the step read the namespace (before the delete's lock).
    let held = false;
    const racing = {
      ...kube,
      get: async (ref: Parameters<FakeKube["get"]>[0]) => {
        const out = await kube.get(ref);
        if (ref.kind === "Namespace" && ref.name === ns && !held) {
          held = true;
          await placeHold(going.id);
        }
        return out;
      },
    } as FakeKube;
    await runDeletionPass(deps(racing));
    const r = await row(going.id);
    expect(held).toBe(true);
    expect(r.progress).toMatchObject({ unit: "step:kubernetes", halted: "legal_hold" });
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
    expect(kube.all("PersistentVolumeClaim")).toHaveLength(1);
  });

  it("passes a Workspace with no namespace straight through (ac-4)", async () => {
    const going = await dueWorkspace("Never used");
    const kube = createFakeKube();
    await runDeletionPass(deps(kube));
    const r = await row(going.id);
    expect(r.progress).toMatchObject({ unit: "step:settlement", kubernetes: null });
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
    // Without a Kubernetes client (sandboxes not configured) too.
    const bare = await dueWorkspace("No sandboxes");
    await runDeletionPass(deps(undefined));
    expect((await row(bare.id)).progress.unit).toBe("step:settlement");
  });

  it("never deletes a namespace labelled for another team", async () => {
    const going = await dueWorkspace("Mislabelled");
    const kube = createFakeKube();
    seedNamespace(kube, going.slug, randomUUID());
    await runDeletionPass(deps(kube));
    expect((await row(going.id)).progress.unit).toBe("step:settlement");
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
    expect(kube.all("Namespace")).toHaveLength(1);
  });

  it("counts a failure and deletes nothing when the admission policy does not confine deletes", async () => {
    const going = await dueWorkspace("No policy");
    const kube = createFakeKube();
    kube.deleteDryRun = () => undefined;
    seedNamespace(kube, going.slug, going.id);
    await runDeletionPass(deps(kube));
    const r = await row(going.id);
    expect(r.progress).toMatchObject({ unit: "step:kubernetes", failures: 1 });
    expect(r.progress.lastError?.step).toBe("kubernetes");
    expect(kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
  });

  it("after 30 minutes Terminating records what is left, alerts once and keeps polling (ac-3)", async () => {
    const going = await dueWorkspace("Stuck K8s");
    const kube = createFakeKube();
    const ns = seedNamespace(kube, going.slug, going.id, ["example.com/hold"]);
    await runDeletionPass(deps(kube));
    const at = kube.peek({ apiVersion: "v1", kind: "Namespace", name: ns });
    if (!at) throw new Error("namespace missing");
    kube.seed({
      ...at,
      status: {
        phase: "Terminating",
        conditions: [
          {
            type: "NamespaceFinalizersRemaining",
            status: "True",
            message:
              "Some content in the namespace has finalizers remaining: example.com/hold in 1 resource instances",
          },
        ],
      },
    });
    clock += NAMESPACE_STUCK_MS + 1_000;
    await runDeletionPass(deps(kube));
    const r = await row(going.id);
    expect(r.state).toBe("deleting");
    expect(r.progress.halted).toBeNull();
    expect(r.progress.kubernetes).toMatchObject({
      namespace: ns,
      stuckAt: new Date(clock).toISOString(),
      finalizers: ["example.com/hold"],
      remaining: [expect.stringContaining("example.com/hold")],
    });
    expect(await metrics.value("kaiju_workspace_deletion_namespaces_stuck", {})).toBe(1);
    expect(await stuckMails("Stuck K8s")).toHaveLength(1);
    // Later ticks: still polled, no second alert, finalizers untouched.
    clock += 60_000;
    await runDeletionPass(deps(kube));
    clock += 60_000;
    await runDeletionPass(deps(kube));
    expect(await stuckMails("Stuck K8s")).toHaveLength(1);
    expect(kube.calls.filter((c) => c.verb === "patch")).toEqual([]);
    expect(
      kube.peek({ apiVersion: "v1", kind: "Namespace", name: ns })?.metadata.finalizers,
    ).toEqual(["example.com/hold"]);
    // An operator fixes it: the step completes and the gauge drops.
    const now = kube.peek({ apiVersion: "v1", kind: "Namespace", name: ns });
    if (!now) throw new Error("namespace missing");
    kube.seed({ ...now, metadata: { ...now.metadata, finalizers: [] } });
    await kube.delete({ apiVersion: "v1", kind: "Namespace", name: ns });
    clock += 60_000;
    await runDeletionPass(deps(kube));
    expect((await row(going.id)).progress.unit).toBe("step:settlement");
    expect(await metrics.value("kaiju_workspace_deletion_namespaces_stuck", {})).toBe(0);
  });
});
