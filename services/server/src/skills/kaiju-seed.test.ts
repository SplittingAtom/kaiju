import { describe, expect, it, vi } from "vitest";
import type { KaijuDb } from "@kaiju/db";
import type { BlobStore } from "../retention/blobs.js";
import { startKaijuSeed, type KaijuSeedResult } from "./kaiju-seed.js";

const deps = {
  db: {} as KaijuDb,
  blobs: {} as BlobStore,
  log: { info() {}, warn() {}, error() {} },
};
const result = (action: KaijuSeedResult["action"]): KaijuSeedResult[] => [
  { name: "pdf", semver: "1.0.0", action },
];

describe("startKaijuSeed (review-317 S3)", () => {
  it("retries a failed seed with backoff until it gets through, then stops", async () => {
    const outcomes = [result("failed"), [], result("created"), result("unchanged")];
    let calls = 0;
    const seed = () => {
      const next = outcomes[calls] ?? result("unchanged");
      calls += 1;
      return calls === 2 ? Promise.reject(new Error("s3 down")) : Promise.resolve(next);
    };
    vi.useFakeTimers();
    try {
      const runner = startKaijuSeed(deps, { retry: { firstMs: 5, maxMs: 20 } }, seed);
      await runner.first;
      expect(calls).toBe(1);
      await vi.runAllTimersAsync(); // the retries, until none is scheduled
      await runner.settled;
      expect(calls).toBe(3);
      expect(vi.getTimerCount()).toBe(0); // stopped: no further retry pending
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a refusal as final and stop() ends the retries", async () => {
    let calls = 0;
    const refused = startKaijuSeed(deps, { retry: { firstMs: 5, maxMs: 5 } }, () => {
      calls += 1;
      return Promise.resolve(result("refused"));
    });
    await refused.settled;
    expect(calls).toBe(1);
    let failing = 0;
    vi.useFakeTimers();
    try {
      const stopped = startKaijuSeed(deps, { retry: { firstMs: 5, maxMs: 5 } }, () => {
        failing += 1;
        return Promise.resolve(result("failed"));
      });
      await stopped.first;
      expect(vi.getTimerCount()).toBe(1); // a retry is scheduled...
      stopped.stop();
      expect(vi.getTimerCount()).toBe(0); // ...and stop() cancelled it
      await vi.runAllTimersAsync();
      expect(failing).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
