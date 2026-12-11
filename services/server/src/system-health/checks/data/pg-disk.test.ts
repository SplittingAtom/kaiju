import { describe, expect, it } from "vitest";
import type { SystemCheckContext } from "../../checks.js";
import { DEFAULT_THRESHOLDS as T } from "../../thresholds.js";
import type { PromQueryName, PromQueryParams, PromResult } from "../storage/prometheus.js";
import { pgDiskCheck, ratePgDisk } from "./pg-disk.js";

// KOBE-966: the database volume's fill, from Prometheus' kubelet volume stats, warns before a full
// volume stops every write.

const sample = (claim: string, value: number) => ({
  labels: { namespace: "kaiju", persistentvolumeclaim: claim },
  value,
});

describe("ratePgDisk", () => {
  it("rates the fullest database volume against the thresholds", () => {
    expect(ratePgDisk({ ok: true, samples: [sample("kaiju-pg-1", 0.42)] }, T)).toEqual({
      status: "green",
      label: "Database volume 42 % used",
      value: "42 %",
    });
    const two = {
      ok: true as const,
      samples: [sample("kaiju-pg-1", 0.5), sample("kaiju-pg-2", 0.8)],
    };
    expect(ratePgDisk(two, T)).toMatchObject({ status: "yellow", value: "80 %" });
    expect(ratePgDisk({ ok: true, samples: [sample("kaiju-pg-1", 0.85)] }, T).status).toBe("red");
  });

  it("says unknown without samples or when Prometheus fails, not configured without it", () => {
    expect(ratePgDisk({ ok: true, samples: [] }, T)).toEqual({
      status: "unknown",
      label: "Prometheus has no metrics for the database volume",
    });
    expect(ratePgDisk({ ok: false, reason: "unreachable" }, T)).toEqual({
      status: "unknown",
      label: "Prometheus not reachable",
    });
    expect(ratePgDisk({ ok: false, reason: "not_configured" }, T).status).toBe("not_configured");
  });
});

describe("pgDiskCheck", () => {
  const ctxWith = (pgVolume: SystemCheckContext["pgVolume"], seen: unknown[]) =>
    ({
      db: {} as SystemCheckContext["db"],
      now: new Date(),
      pgVolume,
      cluster: {
        prometheus: {
          query: (name: PromQueryName, params?: PromQueryParams): Promise<PromResult> => {
            seen.push({ name, params });
            return Promise.resolve({ ok: true, samples: [sample("kaiju-pg-1", 0.1)] });
          },
        },
      },
    }) as unknown as SystemCheckContext;

  it("queries the CloudNativePG cluster's volumes, or the named claim of an external Postgres", async () => {
    const seen: unknown[] = [];
    await pgDiskCheck.run(ctxWith({ namespace: "kaiju", cluster: "kaiju-pg" }, seen));
    await pgDiskCheck.run(ctxWith({ namespace: "db", claim: "pg-data" }, seen));
    expect(seen).toEqual([
      { name: "pgVolume", params: { ns: "kaiju", cluster: "kaiju-pg" } },
      { name: "pgVolume", params: { ns: "db", claim: "pg-data" } },
    ]);
  });

  it("is not configured when Kaiju does not know where the database volume is", async () => {
    const seen: unknown[] = [];
    const r = await pgDiskCheck.run(ctxWith(undefined, seen));
    expect(r.status).toBe("not_configured");
    expect(seen).toEqual([]);
  });

  it("shows its thresholds", () => {
    expect(pgDiskCheck.threshold(T as never)).toBe(
      "Problem: the database volume 85 % full; warning: 75 %",
    );
    expect(pgDiskCheck.card).toBe("database");
  });
});
