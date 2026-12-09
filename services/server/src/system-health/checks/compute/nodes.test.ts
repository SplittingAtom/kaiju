import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS } from "../../thresholds.js";
import { clusterCtx, kubeError, node, pod } from "../../../testing/cluster-health.js";
import { isolationCheck, NODE_IMAGES_CAP, nodeAllocationCheck, nodeImagesCheck } from "./nodes.js";

// KOBE-929 (SH-2 ac-1): node_allocation, node_images and isolation from fake Kubernetes objects.

const SERVER = "registry.example.test/team/kaiju-server:v1";
const SANDBOX = "registry.example.test/team/kaiju-sandbox:v1";

describe("node_allocation (D3: Kaiju's own pods only)", () => {
  const ctx = (cpu: string, extra = {}) =>
    clusterCtx({
      fake: {
        nodes: [node("node-a", { cpu: "4", memory: "8Gi" }), node("node-b")],
        releasePods: [
          pod("server-1", { component: "server", node: "node-a", cpu: cpu, memory: "1Gi" }),
        ],
        teams: [{ namespace: "kaiju-team-ws-a", slug: "ws-a" }],
        teamPods: {
          "kaiju-team-ws-a": [
            pod("sbx-1", { namespace: "kaiju-team-ws-a", node: "node-a", cpu: "1", memory: "1Gi" }),
            // Finished pods hold no requests.
            pod("done", {
              namespace: "kaiju-team-ws-a",
              node: "node-a",
              phase: "Succeeded",
              cpu: "4",
            }),
          ],
        },
        ...extra,
      },
    });

  it("is green under 85 %", async () => {
    const r = await nodeAllocationCheck.run(ctx("1"));
    expect(r).toEqual({
      status: "green",
      label: "Kaiju's share of requests: at most 50 % CPU on any node",
      value: "50 %",
    });
  });

  it("is yellow at 85 % of a node's CPU", async () => {
    const r = await nodeAllocationCheck.run(ctx("2400m"));
    expect(r).toMatchObject({ status: "yellow", value: "85 %" });
    expect(r.label).toContain("node-a");
  });

  it("is red at 95 %", async () => {
    expect(await nodeAllocationCheck.run(ctx("2800m"))).toMatchObject({
      status: "red",
      value: "95 %",
    });
  });

  it("is unknown with the reason when a read is refused", async () => {
    expect(await nodeAllocationCheck.run(ctx("1", { teams: kubeError(403) }))).toEqual({
      status: "unknown",
      label: "Kaiju has no permission to list Workspace namespaces",
    });
    expect(await nodeAllocationCheck.run(clusterCtx({}))).toEqual({
      status: "unknown",
      label: "Not visible to Kaiju",
    });
  });

  it("counts the namespaces it could read when one fails (KOBE-950 ac-1)", async () => {
    const r = await nodeAllocationCheck.run(
      ctx("1", {
        teams: [
          { namespace: "kaiju-team-ws-a", slug: "ws-a" },
          { namespace: "kaiju-team-ws-b", slug: "ws-b" },
        ],
        teamPods: {
          "kaiju-team-ws-a": [
            pod("sbx-1", { namespace: "kaiju-team-ws-a", node: "node-a", cpu: "1", memory: "1Gi" }),
          ],
          "kaiju-team-ws-b": kubeError(403),
        },
      }),
    );
    expect(r).toEqual({
      status: "green",
      label: "Kaiju's share of requests: at most 50 % CPU on any node (1 Workspace not read)",
      value: "50 %",
    });
  });

  it("says in its threshold that other apps' pods are not counted", () => {
    expect(nodeAllocationCheck.threshold(DEFAULT_THRESHOLDS)).toBe(
      "Problem: Kaiju's pods request 95 % of a node's CPU or memory; warning: 85 % (other apps' pods are not counted)",
    );
  });
});

describe("node_images", () => {
  const release = [pod("server-1", { component: "server", image: SERVER })];

  it("is green when every ready node holds the sandbox and server images", async () => {
    const r = await nodeImagesCheck.run(
      clusterCtx({
        sandboxImage: SANDBOX,
        fake: {
          nodes: [
            node("node-a", {
              images: [[SERVER], [SANDBOX, "registry.example.test/team/kaiju-sandbox@sha256:abc"]],
            }),
            node("node-b", { images: [[SERVER, SANDBOX]] }),
            // Not ready, cordoned: not judged.
            node("node-c", { ready: false }),
            node("node-d", { unschedulable: true }),
          ],
          releasePods: release,
        },
      }),
    );
    expect(r).toEqual({
      status: "green",
      label: "Images present on every ready node",
      value: "2 of 2",
    });
  });

  it("is yellow when a ready node lacks one", async () => {
    const r = await nodeImagesCheck.run(
      clusterCtx({
        sandboxImage: SANDBOX,
        fake: {
          nodes: [
            node("node-a", { images: [[SERVER]] }),
            node("node-b", { images: [[SERVER, SANDBOX]] }),
          ],
          releasePods: release,
        },
      }),
    );
    expect(r).toEqual({ status: "yellow", label: "Images missing on node-a", value: "1 of 2" });
  });

  it("does not judge a node whose image list is at the kubelet's cap", async () => {
    const many = Array.from({ length: NODE_IMAGES_CAP }, (_, i) => [
      `registry.example.test/x/other-${i}:1`,
    ]);
    const r = await nodeImagesCheck.run(
      clusterCtx({
        sandboxImage: SANDBOX,
        fake: { nodes: [node("node-a", { images: many })], releasePods: release },
      }),
    );
    expect(r).toEqual({ status: "unknown", label: "Nodes list too many images to tell" });
  });

  it("matches Docker Hub short names", async () => {
    const r = await nodeImagesCheck.run(
      clusterCtx({
        sandboxImage: "busybox",
        fake: {
          nodes: [node("node-a", { images: [["docker.io/library/busybox:latest"]] })],
          releasePods: [],
        },
      }),
    );
    expect(r.status).toBe("green");
  });

  it("is unknown when the nodes cannot be listed", async () => {
    const r = await nodeImagesCheck.run(
      clusterCtx({ sandboxImage: SANDBOX, fake: { nodes: kubeError(500) } }),
    );
    expect(r).toEqual({ status: "unknown", label: "Couldn't list nodes" });
  });
});

describe("isolation", () => {
  const at = new Date();
  it("is green when the gate verified gVisor or Kata", async () => {
    const r = await isolationCheck.run(
      clusterCtx({
        isolation: () => ({
          state: "verified",
          runtimeClassName: "gvisor",
          handler: "runsc",
          checkedAt: at,
        }),
      }),
    );
    expect(r).toEqual({ status: "green", label: "gVisor runtime verified", value: "runsc" });
  });

  it("is red when the runtime is missing, without the gate's message", async () => {
    const r = await isolationCheck.run(
      clusterCtx({
        isolation: () => ({ state: "missing", message: "secret detail", checkedAt: at }),
      }),
    );
    expect(r).toEqual({ status: "red", label: "No isolation runtime: agents are disabled" });
  });

  it("is unknown while checking or without the gate", async () => {
    expect(
      (
        await isolationCheck.run(
          clusterCtx({ isolation: () => ({ state: "checking", runtimeClassName: "gvisor" }) }),
        )
      ).status,
    ).toBe("unknown");
    expect((await isolationCheck.run(clusterCtx({}))).status).toBe("unknown");
  });
});
