import type { KaijuDb } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import type { KubeObject } from "../../../sandbox/manifests.js";
import { clusterCtx, kubeError, NOW, pod } from "../../../testing/cluster-health.js";
import { HealthMemory } from "./sources.js";
import { sandboxPodsCheck, sandboxWakesCheck, warmPoolCheck } from "./sandboxes.js";

// KOBE-929 (SH-2 ac-1): sandbox_pods, sandbox_wakes and warm_pool from fake objects.

const NS_A = "kaiju-team-ws-a";
const NS_B = "kaiju-team-ws-b";
const teams = [
  { namespace: NS_A, slug: "ws-a" },
  { namespace: NS_B, slug: "ws-b" },
];
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe("sandbox_pods", () => {
  const run = (podsA: KubeObject[], podsB: KubeObject[] = []) =>
    sandboxPodsCheck.run(
      clusterCtx({ fake: { teams, teamPods: { [NS_A]: podsA, [NS_B]: podsB } } }),
    );

  it("is green when every sandbox pod runs or is starting", async () => {
    const r = await run([
      pod("a", { namespace: NS_A }),
      pod("b", { namespace: NS_A, phase: "Pending", createdMinutesAgo: 2 }),
    ]);
    expect(r).toEqual({ status: "green", label: "No failed or stuck sandbox pods", value: "0" });
  });

  it("is yellow for one failed (evicted) or stuck pod, naming the Workspace", async () => {
    expect(await run([pod("a", { namespace: NS_A, phase: "Failed" })])).toEqual({
      status: "yellow",
      label: "1 failed in ws-a",
      value: "1",
    });
    expect(
      await run([], [pod("b", { namespace: NS_B, phase: "Pending", createdMinutesAgo: 11 })]),
    ).toEqual({
      status: "yellow",
      label: "1 stuck starting in ws-b",
      value: "1",
    });
  });

  it("is red at 5, or for one Pending over an hour", async () => {
    const five = Array.from({ length: 5 }, (_, i) =>
      pod(`f${i}`, { namespace: NS_A, phase: "Failed" }),
    );
    expect((await run(five)).status).toBe("red");
    expect(
      (await run([pod("s", { namespace: NS_A, phase: "Pending", createdMinutesAgo: 61 })])).status,
    ).toBe("red");
  });

  it("is unknown when the team namespaces cannot be read", async () => {
    const r = await sandboxPodsCheck.run(clusterCtx({ fake: { teams: kubeError(403) } }));
    expect(r).toEqual({ status: "unknown", label: "Kaiju has no permission to list sandbox pods" });
  });

  // KOBE-950 ac-1: one namespace failing (being deleted, timed out) does not blank the check.
  it("reports the namespaces it could read and says how many it could not", async () => {
    const r = await sandboxPodsCheck.run(
      clusterCtx({
        fake: {
          teams,
          teamPods: {
            [NS_A]: [pod("a", { namespace: NS_A, phase: "Failed" })],
            [NS_B]: kubeError(403),
          },
        },
      }),
    );
    expect(r).toEqual({
      status: "yellow",
      label: "1 failed in ws-a (1 Workspace not read)",
      value: "1",
    });
    const green = await sandboxPodsCheck.run(
      clusterCtx({ fake: { teams, teamPods: { [NS_A]: [], [NS_B]: new Error("timed out") } } }),
    );
    expect(green).toEqual({
      status: "green",
      label: "No failed or stuck sandbox pods (1 Workspace not read)",
      value: "0",
    });
  });

  // Coordinator decision on #880: the same namespace unread for over 10 minutes is a Warning,
  // unless its Workspace is being deleted.
  describe("a namespace that stays unread", () => {
    const failingB: Record<string, KubeObject[] | Error> = { [NS_A]: [], [NS_B]: kubeError(403) };
    const deletingDb = (slugs: string[]) => {
      const seen: unknown[] = [];
      const db = {
        execute: async (q: unknown) => {
          seen.push(q);
          return { rows: slugs.map((slug) => ({ slug })) };
        },
      } as unknown as KaijuDb;
      return { db, seen };
    };
    const runAt = (memory: HealthMemory, minutes: number, db?: KaijuDb, pods = failingB) =>
      sandboxPodsCheck.run({
        ...clusterCtx({ memory, fake: { teams, teamPods: pods } }, db ? { db } : {}),
        now: later(minutes),
      });

    it("turns Warning after 10 minutes, naming the Workspace", async () => {
      const memory = new HealthMemory();
      expect((await runAt(memory, 0)).status).toBe("green");
      expect((await runAt(memory, 9)).status).toBe("green");
      expect(await runAt(memory, 11)).toEqual({
        status: "yellow",
        label: "No failed or stuck sandbox pods (1 Workspace not read; ws-b for over 10 minutes)",
        value: "0",
      });
    });

    it("never raises a worse status, and restarts the clock once the namespace reads", async () => {
      const memory = new HealthMemory();
      await runAt(memory, 0);
      await runAt(memory, 5, undefined, { [NS_A]: [], [NS_B]: [] });
      expect((await runAt(memory, 11)).status).toBe("green");
      const five = Array.from({ length: 5 }, (_, i) =>
        pod(`f${i}`, { namespace: NS_A, phase: "Failed" }),
      );
      const red = new HealthMemory();
      await runAt(red, 0, undefined, { [NS_A]: five, [NS_B]: kubeError(403) });
      expect(
        (await runAt(red, 11, undefined, { [NS_A]: five, [NS_B]: kubeError(403) })).status,
      ).toBe("red");
    });

    it("stays OK while that Workspace is being deleted", async () => {
      const memory = new HealthMemory();
      const { db, seen } = deletingDb(["ws-b"]);
      await runAt(memory, 0, db);
      expect(await runAt(memory, 11, db)).toEqual({
        status: "green",
        label: "No failed or stuck sandbox pods (1 Workspace not read)",
        value: "0",
      });
      expect(seen).toHaveLength(1); // asked only once a namespace passed 10 minutes
    });
  });

  it("is unknown only when no team namespace could be read", async () => {
    const r = await sandboxPodsCheck.run(
      clusterCtx({ fake: { teams, teamPods: { [NS_A]: kubeError(403), [NS_B]: kubeError(403) } } }),
    );
    expect(r).toEqual({ status: "unknown", label: "Kaiju has no permission to list sandbox pods" });
  });
});

describe("sandbox_wakes (KOBE-636 ended-pod wakes, from the audit log)", () => {
  const withCount = (n: number) => {
    const seen: unknown[] = [];
    const db = {
      execute: async (q: unknown) => {
        seen.push(q);
        return { rows: [{ n: String(n) }] };
      },
    } as unknown as KaijuDb;
    return { ctx: clusterCtx({}, { db }), seen };
  };

  it.each([
    [0, "green", "No failed wakes in the last hour"],
    [1, "yellow", "1 wake failed in the last hour: the sandbox pod ended"],
    [5, "red", "5 wakes failed in the last hour: the sandbox pod ended"],
  ])("%i failed wakes: %s", async (n, status, label) => {
    const { ctx, seen } = withCount(n);
    expect(await sandboxWakesCheck.run(ctx)).toEqual({ status, label, value: String(n) });
    expect(seen).toHaveLength(1);
  });
});

describe("warm_pool", () => {
  const pool = (ready: number | undefined, replicas = 1, name = "kaiju-sandbox"): KubeObject => ({
    apiVersion: "extensions.agents.x-k8s.io/v1beta1",
    kind: "SandboxWarmPool",
    metadata: { name, namespace: NS_A },
    spec: { replicas },
    status: ready === undefined ? {} : { readyReplicas: ready },
  });
  const ctx = (memory: HealthMemory, pools: KubeObject[], minutes = 0) => ({
    ...clusterCtx({ memory, fake: { teams, warmPools: { [NS_A]: pools } } }),
    now: later(minutes),
  });

  it("is green when full, and ignores pools scaled to zero", async () => {
    const r = await warmPoolCheck.run(
      ctx(new HealthMemory(), [pool(1), pool(undefined, 0, "kaiju-skill-eval")]),
    );
    expect(r).toEqual({ status: "green", label: "1 warm pool full", value: "1 of 1 ready" });
  });

  it("is green while filling, yellow when below desired for 10 minutes", async () => {
    const memory = new HealthMemory();
    expect((await warmPoolCheck.run(ctx(memory, [pool(1, 2)]))).status).toBe("green");
    expect(await warmPoolCheck.run(ctx(memory, [pool(1, 2)], 10))).toEqual({
      status: "yellow",
      label: "Warm pool below desired in ws-a",
      value: "1 of 2 ready",
    });
  });

  it("is red when none is ready for 10 minutes", async () => {
    const memory = new HealthMemory();
    await warmPoolCheck.run(ctx(memory, [pool(0)]));
    expect(await warmPoolCheck.run(ctx(memory, [pool(undefined)], 11))).toEqual({
      status: "red",
      label: "No warm sandbox ready in ws-a",
      value: "0 of 1 ready",
    });
    // Recovered: the clock starts over.
    await warmPoolCheck.run(ctx(memory, [pool(1)], 12));
    expect((await warmPoolCheck.run(ctx(memory, [pool(0)], 13))).status).toBe("green");
  });

  it("is unknown without the get/list grant", async () => {
    const r = await warmPoolCheck.run(clusterCtx({ fake: { teams, warmPools: kubeError(403) } }));
    expect(r).toEqual({ status: "unknown", label: "Kaiju has no permission to list warm pools" });
  });

  it("keeps a failing namespace's clock and reports the rest (KOBE-950 ac-1)", async () => {
    const memory = new HealthMemory();
    const run = (poolsA: KubeObject[] | Error, minutes: number) =>
      warmPoolCheck.run({
        ...clusterCtx({ memory, fake: { teams, warmPools: { [NS_A]: poolsA } } }),
        now: later(minutes),
      });
    await run([pool(0)], 0);
    expect(await run(kubeError(500), 5)).toEqual({
      status: "green",
      label: "No warm pools configured (1 Workspace not read)",
    });
    // The empty pool's clock was not reset by the failed read.
    expect((await run([pool(0)], 11)).status).toBe("red");
  });
});
