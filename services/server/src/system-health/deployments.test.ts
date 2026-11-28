import { describe, expect, it } from "vitest";
import { KubeApiError, type KubeClient } from "../sandbox/kube.js";
import { createDeploymentReader, kaijuDeployments } from "./deployments.js";

// KOBE-852: Kaiju's Deployments and their replicas for the system health summary.

const dep = (name: string, chart: string | null, replicas?: number, available?: number) => ({
  metadata: {
    name,
    labels: {
      ...(chart ? { "helm.sh/chart": chart } : {}),
      "app.kubernetes.io/component": name.replace("kaiju-", ""),
    },
  },
  spec: replicas === undefined ? {} : { replicas },
  status: available === undefined ? {} : { availableReplicas: available },
});

describe("kaijuDeployments", () => {
  it("keeps the chart's Deployments, defaults replicas to 1 and drops scaled-to-zero ones", () => {
    expect(
      kaijuDeployments([
        dep("kaiju-web", "kaiju-1.4.0", 2, 2),
        dep("kaiju-server", "kaiju-1.4.0", undefined, undefined),
        dep("kaiju-clamav", "kaiju-1.4.0", 0, 0),
        dep("someone-else", "other-0.1.0", 1, 0),
        dep("unlabelled", null, 1, 0),
      ]),
    ).toEqual([
      { component: "server", desired: 1, available: 0 },
      { component: "web", desired: 2, available: 2 },
    ]);
  });
});

describe("createDeploymentReader", () => {
  const kube = (list: KubeClient["list"]) => ({ list }) as unknown as KubeClient;

  it("lists the release namespace once per TTL", async () => {
    let calls = 0;
    let t = 0;
    const reader = createDeploymentReader({
      kube: kube(async (apiVersion, kind, namespace) => {
        calls += 1;
        expect([apiVersion, kind, namespace]).toEqual(["apps/v1", "Deployment", "kaiju"]);
        return [dep("kaiju-web", "kaiju-1.4.0", 1, 1)] as never;
      }),
      namespace: "kaiju",
      ttlMs: 1000,
      now: () => t,
    });
    expect(await reader.list()).toEqual({
      available: true,
      deployments: [{ component: "web", desired: 1, available: 1 }],
    });
    await reader.list();
    expect(calls).toBe(1);
    t = 1000;
    await reader.list();
    expect(calls).toBe(2);
  });

  it("answers unavailable with the reason when the list is refused", async () => {
    const reader = createDeploymentReader({
      kube: kube(async () => {
        throw new KubeApiError(403, "deployments.apps is forbidden");
      }),
      namespace: "kaiju",
    });
    expect(await reader.list()).toEqual({ available: false, reason: "forbidden" });
  });
});
