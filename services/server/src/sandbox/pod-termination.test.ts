import { describe, expect, it } from "vitest";
import type { KubeObject } from "./manifests.js";
import { podTermination, staleImageCrashLoop } from "./pod-termination.js";

const pod = (status: Record<string, unknown>): KubeObject => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "u-1", namespace: "kaiju-team-finance" },
  status,
});

/** The shape the kubelet leaves behind for a home emptyDir over its sizeLimit (gate1, 2026-11-12). */
const EVICTED_HOME = {
  phase: "Failed",
  reason: "Evicted",
  message: 'Usage of EmptyDir volume "home" exceeds the limit "1Gi". ',
  containerStatuses: [
    {
      name: "agent",
      ready: false,
      state: { terminated: { exitCode: 137, reason: "Error" } },
    },
  ],
};

describe("podTermination (KOBE-636)", () => {
  it("reads an emptyDir eviction as out of space, keeping the kubelet's words", () => {
    expect(podTermination(pod(EVICTED_HOME))).toEqual({
      phase: "Failed",
      cause: "out_of_space",
      reason: "Evicted",
      message: 'Usage of EmptyDir volume "home" exceeds the limit "1Gi".',
    });
  });

  it("knows container and node ephemeral-storage evictions as out of space", () => {
    for (const message of [
      "Pod ephemeral local storage usage exceeds the total limit of containers 4Gi.",
      "The node was low on resource: ephemeral-storage. Threshold quantity: 10Gi, available: 2Gi.",
    ]) {
      expect(podTermination(pod({ phase: "Failed", reason: "Evicted", message }))?.cause).toBe(
        "out_of_space",
      );
    }
  });

  it("knows memory evictions and OOM kills", () => {
    expect(
      podTermination(
        pod({
          phase: "Failed",
          reason: "Evicted",
          message: "The node was low on resource: memory.",
        }),
      )?.cause,
    ).toBe("out_of_memory");
    expect(
      podTermination(
        pod({
          phase: "Failed",
          containerStatuses: [{ state: { terminated: { reason: "OOMKilled", exitCode: 137 } } }],
        }),
      ),
    ).toMatchObject({ cause: "out_of_memory", reason: "OOMKilled" });
  });

  it("calls anything else stopped, and a live or missing pod not terminated", () => {
    expect(podTermination(pod({ phase: "Succeeded" }))).toMatchObject({
      phase: "Succeeded",
      cause: "stopped",
      reason: "",
    });
    for (const phase of ["Pending", "Running", "Unknown", undefined]) {
      expect(podTermination(pod({ phase }))).toBeUndefined();
    }
    expect(podTermination(undefined)).toBeUndefined();
  });

  it("strips control characters and bounds what it keeps", () => {
    const t = podTermination(
      pod({
        phase: "Failed",
        reason: `Evicted\n${"x".repeat(100)}`,
        message: "a\u0000b".repeat(500),
      }),
    );
    expect(t?.reason.length).toBeLessThanOrEqual(64);
    expect(t?.message.length).toBeLessThanOrEqual(400);
    // eslint-disable-next-line no-control-regex
    expect(`${t?.reason}${t?.message}`).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe("staleImageCrashLoop (KOBE-904)", () => {
  const CURRENT = "ghcr.io/splittingatom/kaiju-sandbox:local-new";
  const OLD = "ghcr.io/splittingatom/kaiju-sandbox:local-old";
  /** A running pod whose agent the server refused (`unsupported_version`, exit 1) and restarts. */
  const crashLooping = (image: string, status: Record<string, unknown> = {}): KubeObject => ({
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: "u-1", namespace: "kaiju-team-finance" },
    spec: { containers: [{ name: "agent", image }] },
    status: {
      phase: "Running",
      containerStatuses: [
        {
          name: "agent",
          ready: false,
          restartCount: 3,
          state: { waiting: { reason: "CrashLoopBackOff", message: "back-off 40s" } },
          lastState: { terminated: { exitCode: 1, reason: "Error" } },
        },
      ],
      ...status,
    },
  });

  it("reports a pod crash-looping on an image other than the current one", () => {
    expect(staleImageCrashLoop(crashLooping(OLD), CURRENT)).toEqual({
      phase: "Running",
      cause: "stopped",
      reason: "CrashLoopBackOff",
      message: "",
    });
  });

  it("also between restarts: restarted, not ready, on an old image", () => {
    const between = crashLooping(OLD);
    const status = between["status"] as { containerStatuses: Record<string, unknown>[] };
    const [agent] = status.containerStatuses;
    const pod = crashLooping(OLD, {
      containerStatuses: [{ ...agent, state: { running: { startedAt: "now" } } }],
    });
    expect(staleImageCrashLoop(pod, CURRENT)?.reason).toBe("Error");
  });

  it("leaves a pod on the current image alone (that crash is awaitReady's to report)", () => {
    expect(staleImageCrashLoop(crashLooping(CURRENT), CURRENT)).toBeUndefined();
  });

  it("leaves a healthy pod on an old image alone (an accepted previous Pi minor keeps running)", () => {
    const healthy = crashLooping(OLD, {
      containerStatuses: [{ name: "agent", ready: true, restartCount: 0, state: { running: {} } }],
    });
    expect(staleImageCrashLoop(healthy, CURRENT)).toBeUndefined();
    const restartedButReady = crashLooping(OLD, {
      containerStatuses: [{ name: "agent", ready: true, restartCount: 2, state: { running: {} } }],
    });
    expect(staleImageCrashLoop(restartedButReady, CURRENT)).toBeUndefined();
  });

  it("leaves an ended pod to podTermination and a missing pod alone", () => {
    expect(staleImageCrashLoop(crashLooping(OLD, { phase: "Failed" }), CURRENT)).toBeUndefined();
    expect(staleImageCrashLoop(undefined, CURRENT)).toBeUndefined();
  });
});
