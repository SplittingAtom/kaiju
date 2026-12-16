import { describe, expect, it } from "vitest";
import { eraHintOf, readStoredProtocol, watchProtocol } from "./stored-protocol.js";

const LEGACY = { era: "legacy", version: "2025-11-25" } as const;
const MODERN = { era: "modern", version: "2026-07-28", discover: { ttlMs: 1 } } as const;

describe("stored protocol (KOBE-1012)", () => {
  it("reads a stored record and ignores anything else", () => {
    expect(readStoredProtocol(LEGACY)).toEqual(LEGACY);
    expect(readStoredProtocol(MODERN)).toEqual(MODERN);
    expect(readStoredProtocol({ era: "legacy" })).toBeUndefined();
    expect(readStoredProtocol("modern")).toBeUndefined();
    expect(readStoredProtocol(undefined)).toBeUndefined();
  });

  it("hints legacy, modern only with its discover result, else nothing", () => {
    expect(eraHintOf(LEGACY)).toEqual({ kind: "legacy" });
    expect(eraHintOf(MODERN)).toEqual({ kind: "modern", discover: { ttlMs: 1 } });
    expect(eraHintOf({ era: "modern", version: "2026-07-28" })).toBeUndefined();
    expect(eraHintOf(undefined)).toBeUndefined();
  });

  it("reports once a session negotiated another era or version than stored", () => {
    const reports: number[] = [];
    const watch = watchProtocol(LEGACY, () => reports.push(1));
    expect(watch.session.era).toEqual({ kind: "legacy" });
    watch.session.onEra({ kind: "modern", version: "2026-07-28", discover: {} });
    watch.settle({ ok: true, result: {} });
    expect(reports).toHaveLength(1);
  });

  it("reports a call from the record that failed the way a changed protocol does", () => {
    for (const failure of ["unsupported_version", "header_mismatch", "protocol_error"] as const) {
      const reports: number[] = [];
      watchProtocol(MODERN, () => reports.push(1)).settle({ ok: false, failure });
      expect(reports, failure).toHaveLength(1);
    }
    const reports: number[] = [];
    watchProtocol(MODERN, () => reports.push(1)).settle({ ok: false, failure: "auth_required" });
    watchProtocol(MODERN, () => reports.push(1)).settle({ ok: false, failure: "timeout" });
    // A 5xx or 429 (a flapping upstream) never forces a re-probe (review M2).
    watchProtocol(MODERN, () => reports.push(1)).settle({ ok: false, failure: "http_error" });
    expect(reports).toEqual([]);
  });

  it("reports nothing when it matches, or with no record to compare", () => {
    const reports: number[] = [];
    const same = watchProtocol(LEGACY, () => reports.push(1));
    same.session.onEra({ kind: "legacy", version: "2025-11-25" });
    same.settle({ ok: true, result: {} });
    const none = watchProtocol(undefined, () => reports.push(1));
    expect(none.session.era).toBeUndefined();
    none.session.onEra({ kind: "legacy", version: "2025-06-18" });
    none.settle({ ok: false, failure: "http_error" });
    expect(reports).toEqual([]);
  });
});
