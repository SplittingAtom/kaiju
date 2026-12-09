import { describe, expect, it } from "vitest";
import { FAST_INTERVAL_MS, SLOW_INTERVAL_MS } from "./checks.js";
import {
  cardSummary,
  historyCells,
  HISTORY_CELL_MS,
  HISTORY_CELLS,
  type PageCheck,
} from "./page.js";
import { isForced, REFRESH_SLOW_MIN_MS } from "./runner.js";

// KOBE-931 (SH-4 ac-1): the page's card lines, its 24 h strip and what Refresh re-runs.

const row = (id: string, status: PageCheck["status"], label = `${id} label`): PageCheck => ({
  id,
  title: id.toUpperCase(),
  card: "compute",
  status,
  label,
  value: null,
  threshold: null,
  href: null,
  docs: `/docs/admin/system-health#${id}`,
  checkedAt: null,
  changedAt: null,
  history: [],
});

describe("cardSummary", () => {
  it("names the worst counted row", () => {
    expect(cardSummary([row("a", "green"), row("b", "red", "down"), row("c", "yellow")])).toBe(
      "B: down",
    );
  });

  it("counts OK rows and leaves not_configured out", () => {
    expect(cardSummary([row("a", "green"), row("b", "not_configured")])).toBe("1 check OK");
    expect(cardSummary([row("a", "green"), row("b", "green")])).toBe("All 2 checks OK");
    expect(cardSummary([row("b", "not_configured")])).toBe("Nothing set up to check");
  });
});

describe("historyCells", () => {
  const start = Date.UTC(2026, 11, 1);
  const cell = (n: number, offsetMs = 0) => start + n * HISTORY_CELL_MS + offsetMs;

  it("is empty before the first result, then carries the status forward", () => {
    const cells = historyCells([{ status: "green", at: cell(10, 60_000) }], start);
    expect(cells).toHaveLength(HISTORY_CELLS);
    expect(cells[9]).toBeNull();
    expect(cells[10]).toBe("green");
    expect(cells.at(-1)).toBe("green");
  });

  it("keeps the worst status of a cell, even a short one", () => {
    const cells = historyCells(
      [
        { status: "green", at: start - 1_000 },
        { status: "red", at: cell(5, 1_000) },
        { status: "green", at: cell(5, 2_000) },
        { status: "unknown", at: cell(7) },
      ],
      start,
    );
    expect(cells[0]).toBe("green");
    expect(cells[4]).toBe("green");
    expect(cells[5]).toBe("red");
    expect(cells[6]).toBe("green");
    expect(cells[7]).toBe("unknown");
  });
});

describe("isForced (Refresh)", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const fast = { id: "a", intervalMs: FAST_INTERVAL_MS };
  const slow = { id: "b", intervalMs: SLOW_INTERVAL_MS };

  it("re-runs every fast check, and a slow one only when 2 min old or more", () => {
    const scope = { kind: "refresh" } as const;
    expect(isForced(fast, ago(1_000), now, scope)).toBe(true);
    expect(isForced(slow, ago(REFRESH_SLOW_MIN_MS - 1), now, scope)).toBe(false);
    expect(isForced(slow, ago(REFRESH_SLOW_MIN_MS), now, scope)).toBe(true);
    expect(isForced(slow, null, now, scope)).toBe(true);
  });

  it("re-runs only the named checks for the test override", () => {
    const scope = { kind: "only", ids: ["b"] } as const;
    expect(isForced(fast, null, now, scope)).toBe(false);
    expect(isForced(slow, ago(1_000), now, scope)).toBe(true);
  });
});
