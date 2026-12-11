import { describe, expect, it } from "vitest";
import {
  FAST_INTERVAL_MS,
  SLOW_INTERVAL_MS,
  SYSTEM_CHECKS,
  SYSTEM_HEALTH_DOCS,
} from "../checks.js";
import { bytes, docsFor, DOCS_PAGE, duration, FAST_MS, SLOW_MS } from "./shared.js";
import { SH3_CHECKS } from "./sh3.js";

// KOBE-930: SH-3's copies of the registry constants (kept apart to avoid an import cycle).
describe("SH-3 shared helpers", () => {
  it("repeat the registry's intervals and guide page", () => {
    expect(FAST_MS).toBe(FAST_INTERVAL_MS);
    expect(SLOW_MS).toBe(SLOW_INTERVAL_MS);
    expect(DOCS_PAGE).toBe(SYSTEM_HEALTH_DOCS);
    expect(docsFor("pg_long_tx")).toBe("/docs/admin/system-health#pg-long-tx");
  });

  it("registers every SH-3 check once, after SH-1's, with unique ids", () => {
    const ids = SYSTEM_CHECKS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(-SH3_CHECKS.length)).toEqual(SH3_CHECKS.map((c) => c.id));
    expect(SH3_CHECKS.map((c) => c.id)).toEqual([
      "pg_connections",
      "pg_size",
      "pg_disk",
      "pg_long_tx",
      "migrations",
      "pg_replication",
      "backup_age",
      "audit_chain",
      "site_budget",
      "connectors",
      "egress_proxy",
      "mcp_proxy",
      "embeddings",
      "mail",
      "audit_forwarding",
      "scheduler",
      "workspace_sync",
      "tls_expiry",
      "break_glass",
      "sso",
    ]);
  });

  it("puts each check on its card", () => {
    const card = Object.fromEntries(SH3_CHECKS.map((c) => [c.id, c.card]));
    expect(card.pg_long_tx).toBe("database");
    expect(card.audit_chain).toBe("database");
    expect(card.mail).toBe("services");
    expect(card.tls_expiry).toBe("security");
    expect(card.break_glass).toBe("security");
  });

  it("formats durations and sizes", () => {
    expect(duration(45_000)).toBe("45 s");
    expect(duration(12 * 60_000)).toBe("12 min");
    expect(duration(3 * 3_600_000)).toBe("3 h");
    expect(duration(4 * 86_400_000)).toBe("4 days");
    expect(bytes(512)).toBe("512 B");
    expect(bytes(3.4 * 1024 ** 3)).toBe("3.4 GB");
    expect(bytes(512 * 1024 ** 2)).toBe("512 MB");
  });
});
