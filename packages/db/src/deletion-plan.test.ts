import { describe, expect, it } from "vitest";
import {
  DELETION_PLAN,
  DELETION_STEPS,
  SAME_STATEMENT_EDGES,
  SITE_REFERENCE_PLAN,
  deletionPosition,
  deletionRoot,
  deletionSequence,
} from "./deletion-plan.js";
import { TEAM_REFERENCING_SITE_WIDE, TEAM_TABLES, isTeamTable } from "./tenancy.js";

/**
 * KOBE-792 (DW-5, spec delete-workspace §5.7, D8): every team table maps to exactly one step of
 * the Workspace deletion, like the probe fixtures, so a new table (the Workspace git tables, future
 * areas) cannot be forgotten. The FK order is checked against the live schema in
 * deletion-plan.db.test.ts.
 */
describe("deletion plan coverage (ac-1)", () => {
  it("has exactly one entry for every team table, and nothing else", () => {
    const keys = Object.keys(DELETION_PLAN);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual([...TEAM_TABLES].sort());
  });

  it("covers the Workspace git connection tables", () => {
    for (const t of ["git_connections", "git_repositories", "git_conversions"] as const) {
      expect(DELETION_PLAN[t], t).toBeDefined();
    }
  });

  it("has a disposition for every site-wide table that references a Workspace", () => {
    expect(Object.keys(SITE_REFERENCE_PLAN).sort()).toEqual(
      Object.keys(TEAM_REFERENCING_SITE_WIDE).sort(),
    );
  });
});

describe("deletion plan shape", () => {
  it("names only known steps, with one order per step", () => {
    const seen = new Map<string, string>();
    for (const [table, plan] of Object.entries(DELETION_PLAN)) {
      if (plan.kind === "purged-by") continue;
      expect(DELETION_STEPS, table).toContain(plan.step);
      const key = `${plan.step}#${plan.order}`;
      expect(seen.get(key), `${table} shares ${key}`).toBeUndefined();
      seen.set(key, table);
    }
  });

  it("resolves every purged-by chain to a table a step deletes, without cycles", () => {
    for (const table of TEAM_TABLES) {
      const root = deletionRoot(table);
      expect(DELETION_PLAN[root].kind, table).not.toBe("purged-by");
    }
  });

  it("purges a table in the same statement only when its purger says it deletes it", () => {
    for (const [table, plan] of Object.entries(DELETION_PLAN)) {
      if (plan.kind === "purged-by" && plan.via === "statement") {
        const by = DELETION_PLAN[plan.by];
        expect(by.kind, table).toBe("custom");
        expect(by.kind === "custom" ? by.deletes : [], table).toContain(table);
      }
      if (plan.kind === "custom") {
        for (const child of plan.deletes ?? []) {
          expect(DELETION_PLAN[child], child).toEqual(
            expect.objectContaining({ kind: "purged-by", by: table, via: "statement" }),
          );
        }
      }
    }
  });

  it("lists same-statement edges only between tables of one purge", () => {
    for (const e of SAME_STATEMENT_EDGES) {
      expect(isTeamTable(e.child) && isTeamTable(e.parent)).toBe(true);
      expect(deletionRoot(e.child), `${e.child} -> ${e.parent}`).toBe(deletionRoot(e.parent));
      expect(e.reason.length).toBeGreaterThan(20);
    }
  });

  it("deletes team_members last in the memberships step (the authz middleware refuses from there on)", () => {
    const memberships = deletionSequence().filter((e) => e.step === "memberships");
    expect(memberships.at(-1)?.table).toBe("team_members");
  });
});

describe("deletionSequence()", () => {
  it("orders the deleted tables by step, then order, and reaches every team table", () => {
    const seq = deletionSequence();
    const positions = seq.map((e) => deletionPosition(e.table));
    const sorted = [...positions].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    expect(positions).toEqual(sorted);
    const roots = new Set(seq.map((e) => e.table));
    for (const table of TEAM_TABLES) expect(roots.has(deletionRoot(table)), table).toBe(true);
    expect(seq.every((e) => DELETION_PLAN[e.table].kind !== "purged-by")).toBe(true);
  });

  it("puts a purged table at its purger's position", () => {
    expect(deletionPosition("run_events")).toEqual(deletionPosition("threads"));
    expect(deletionRoot("run_events")).toBe("threads");
  });
});
