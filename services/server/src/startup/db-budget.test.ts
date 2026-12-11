import { describe, expect, it, vi } from "vitest";
import {
  checkConnectionBudget,
  connectionBudget,
  HINT_CONNECTIONS,
  SITE_FACTS_POOL_MAX,
} from "./db-budget.js";

const DEFAULTS = {
  serverReplicas: 2,
  poolMax: 10,
  streamPoolMax: 4,
  siteFactsPoolMax: SITE_FACTS_POOL_MAX,
} as const;

const pool = (max: string) => ({
  query: vi.fn(() => Promise.resolve({ rows: [{ max_connections: max }] })),
});

describe("connection budget (KOBE-736)", () => {
  it("adds replicas x (pool + stream pool + Site facts pool + listener + hint sender) to the other components", () => {
    // Chart defaults: 2 x (10 + 4 + 4 + 1 + 1) + scheduler 16 + gateway 26 + egress 11
    expect(connectionBudget({ ...DEFAULTS, peerConnections: 53 })).toBe(93);
    expect(
      connectionBudget({
        serverReplicas: 1,
        poolMax: 5,
        streamPoolMax: 2,
        siteFactsPoolMax: 4,
        peerConnections: 0,
      }),
    ).toBe(13);
  });

  it("counts the KOBE-979 run hint connection of every server pod", () => {
    expect(HINT_CONNECTIONS).toBe(1);
    expect(connectionBudget({ ...DEFAULTS, peerConnections: 0 })).toBe(2 * (10 + 4 + 4 + 1 + 1));
  });

  it("counts the KOBE-934 Site facts pool the server opens beside its query pool", () => {
    expect(SITE_FACTS_POOL_MAX).toBe(4);
    const without = connectionBudget({ ...DEFAULTS, siteFactsPoolMax: 0, peerConnections: 0 });
    expect(connectionBudget({ ...DEFAULTS, peerConnections: 0 }) - without).toBe(2 * 4);
  });

  it("warns when the budget exceeds max_connections minus 10", async () => {
    const warn = vi.fn();
    const result = await checkConnectionBudget(
      pool("90"),
      { ...DEFAULTS, peerConnections: 50 },
      { warn, info: vi.fn() },
    );
    expect(result).toEqual({ budget: 90, maxConnections: 90, exceeded: true });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ budget: 90, maxConnections: 90, headroom: 10 }),
      "postgres connection budget exceeds max_connections",
    );
  });

  it("stays quiet within the limit", async () => {
    const warn = vi.fn();
    const result = await checkConnectionBudget(
      pool("100"),
      { ...DEFAULTS, peerConnections: 50 },
      { warn, info: vi.fn() },
    );
    expect(result?.exceeded).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns nothing for an unreadable max_connections", async () => {
    const warn = vi.fn();
    const result = await checkConnectionBudget(
      pool("lots"),
      { ...DEFAULTS, serverReplicas: 1, peerConnections: 0 },
      { warn, info: vi.fn() },
    );
    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});
