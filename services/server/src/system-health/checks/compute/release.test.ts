import { describe, expect, it } from "vitest";
import { clusterCtx, kubeError, NOW, pod } from "../../../testing/cluster-health.js";
import { HealthMemory } from "./sources.js";
import { restartsCheck, versionsCheck } from "./release.js";

// KOBE-929 (SH-2 ac-1): restarts and versions from fake pods of the release namespace.

const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe("restarts", () => {
  it("is green without restarts", async () => {
    const r = await restartsCheck.run(
      clusterCtx({
        fake: {
          releasePods: [
            pod("server-1", { component: "server", restartCount: 7, lastEndedMinutesAgo: 600 }),
          ],
        },
      }),
    );
    expect(r).toEqual({
      status: "green",
      label: "No restarts in the last hour",
      value: "0 in 1 h",
    });
  });

  it("is yellow at 3 restarts of one pod within the hour (counted between passes)", async () => {
    const memory = new HealthMemory();
    const at = (count: number) =>
      clusterCtx({
        memory,
        fake: {
          releasePods: [
            pod("server-1", { component: "server", restartCount: count, lastEndedMinutesAgo: 1 }),
          ],
        },
      });
    expect((await restartsCheck.run(at(10))).status).toBe("green"); // first look: 1 within the hour
    const second = await restartsCheck.run({ ...at(13), now: later(20) });
    expect(second).toEqual({
      status: "yellow",
      label: "server restarting often",
      value: "3 in 1 h",
    });
    // Over an hour later the old sample has gone: only the new restarts count.
    const third = await restartsCheck.run({ ...at(13), now: later(70) });
    expect(third.status).toBe("green");
  });

  it("is red for a pod in CrashLoopBackOff", async () => {
    const r = await restartsCheck.run(
      clusterCtx({
        fake: {
          releasePods: [
            pod("web-1", { component: "web", waiting: "CrashLoopBackOff", restartCount: 2 }),
          ],
        },
      }),
    );
    expect(r).toMatchObject({ status: "red", label: "web crash-looping" });
  });

  it("is unknown when pods cannot be listed or none run", async () => {
    expect(await restartsCheck.run(clusterCtx({ fake: { releasePods: kubeError(403) } }))).toEqual({
      status: "unknown",
      label: "Kaiju has no permission to list Kaiju's pods",
    });
    expect((await restartsCheck.run(clusterCtx({ fake: { releasePods: [] } }))).status).toBe(
      "unknown",
    );
    expect((await restartsCheck.run(clusterCtx({}))).status).toBe("unknown");
  });
});

describe("versions", () => {
  const pods = (webTag: string) => [
    pod("server-1", { component: "server", image: "registry.example.test/team/kaiju-server:v2" }),
    pod("web-1", { component: "web", image: `registry.example.test/team/kaiju-web:${webTag}` }),
    // Third-party images and Job pods do not count.
    pod("bifrost-1", { component: "bifrost", image: "docker.io/maximhq/bifrost:1.2.3" }),
    pod("migrate-1", {
      component: "migrate",
      owner: "Job",
      image: "registry.example.test/team/kaiju-server:v1",
    }),
  ];

  it("is green with one tag, naming it", async () => {
    expect(await versionsCheck.run(clusterCtx({ fake: { releasePods: pods("v2") } }))).toEqual({
      status: "green",
      label: "All services on one version",
      value: "v2",
    });
  });

  it("is green while a rollout is under 15 minutes, yellow after", async () => {
    const memory = new HealthMemory();
    const ctx = clusterCtx({ memory, fake: { releasePods: pods("v1") } });
    expect(await versionsCheck.run(ctx)).toEqual({
      status: "green",
      label: "Upgrade rolling out",
      value: "2 tags",
    });
    expect(await versionsCheck.run({ ...ctx, now: later(16) })).toEqual({
      status: "yellow",
      label: "Services on 2 image tags for over 15 minutes",
      value: "2 tags",
    });
    // Once on one tag the clock resets.
    await versionsCheck.run({
      ...clusterCtx({ memory, fake: { releasePods: pods("v2") } }),
      now: later(17),
    });
    expect((await versionsCheck.run({ ...ctx, now: later(18) })).status).toBe("green");
  });

  it("is unknown without Kaiju images or access", async () => {
    expect((await versionsCheck.run(clusterCtx({ fake: { releasePods: [] } }))).status).toBe(
      "unknown",
    );
    expect(
      (await versionsCheck.run(clusterCtx({ fake: { releasePods: kubeError(500) } }))).label,
    ).toBe("Couldn't list Kaiju's pods");
  });
});
