import { describe, expect, it } from "vitest";
import { DELETION_STEPS, deletionSequence } from "@kaiju/db";
import {
  BUSY_LIMIT_MS,
  MAX_FAILURES,
  afterBusy,
  isKnownUnit,
  restartUnknownUnit,
  afterFailure,
  afterSuccess,
  backoffMs,
  deletionUnits,
  errorSummary,
  initialProgress,
  parseProgress,
  readiness,
  unitIndex,
} from "./progress.js";
import { tableBatch } from "./table-steps.js";
import { KubeApiError } from "../sandbox/kube.js";

const at = (iso: string) => new Date(iso);

describe("deletion units (KOBE-793)", () => {
  it("run the freeze check, every table of steps 1-11 in plan order, then the later steps", () => {
    const units = deletionUnits();
    expect(units[0]).toMatchObject({ key: "freeze", kind: "freeze" });
    const tables = units.filter((u) => u.kind === "table").map((u) => u.table);
    expect(tables).toEqual(
      deletionSequence()
        .filter((e) => e.step !== "object-storage")
        .map((e) => e.table),
    );
    expect(units.filter((u) => u.kind === "later").map((u) => u.step)).toEqual([
      "object-storage",
      "kubernetes",
      "settlement",
      "verify",
    ]);
    // Steps stay contiguous, so a step completes exactly once.
    const steps = units.map((u) => u.step);
    const seen = new Set<string>();
    steps.forEach((s, i) => {
      if (i > 0 && steps[i - 1] !== s) expect(seen.has(s), s).toBe(false);
      seen.add(s);
    });
    expect(DELETION_STEPS.filter((s) => s !== "object-storage").every((s) => seen.has(s))).toBe(
      true,
    );
  });

  it("have a batch for every table unit", () => {
    for (const u of deletionUnits())
      if (u.kind === "table") expect(() => tableBatch(u.table)).not.toThrow();
  });

  it("finds a unit by key and starts over at the freeze check for an unknown one", () => {
    expect(unitIndex("table:threads")).toBeGreaterThan(0);
    expect(unitIndex("table:no_such_table")).toBe(0);
  });
});

describe("progress (KOBE-793)", () => {
  it("reads progress written before busySince existed", () => {
    const { busySince: _drop, ...old } = { ...initialProgress(), unit: "table:threads" };
    expect(parseProgress(old)).toMatchObject({ unit: "table:threads", busySince: null });
  });

  it("restarts an unknown unit at the freeze check, counted as a failure (review M1)", () => {
    const now = at("2026-11-29T10:00:00Z");
    expect(isKnownUnit("table:gone")).toBe(false);
    expect(isKnownUnit("table:threads")).toBe(true);
    const p = restartUnknownUnit({ ...initialProgress(), unit: "table:gone" }, now, now);
    expect(p).toMatchObject({ unit: "freeze", failures: 1, lastError: { step: "plan" } });
    expect(p.nextAttemptAt).not.toBeNull();
  });

  it("counts an hour of busy batches as one failure and never resets failures (review L2)", () => {
    const t0 = at("2026-11-29T10:00:00Z");
    const later = (ms: number) => new Date(t0.getTime() + ms);
    const p0 = { ...initialProgress(), failures: 3 };
    const p1 = afterBusy(p0, "threads", t0, t0);
    expect(p1).toMatchObject({ busySince: t0.toISOString(), failures: 3 });
    if (!p1) throw new Error("unreachable");
    expect(afterBusy(p1, "threads", later(60_000), later(60_000))).toBeUndefined();
    const p2 = afterBusy(p1, "threads", later(BUSY_LIMIT_MS), later(BUSY_LIMIT_MS));
    expect(p2).toMatchObject({ failures: 4, busySince: later(BUSY_LIMIT_MS).toISOString() });
    expect(p2?.lastError?.message).toMatch(/held by other transactions/);
    expect(afterSuccess(p2 ?? p1).busySince).toBeNull();
  });

  it("parses what it wrote and falls back to the start for anything else", () => {
    const p = { ...initialProgress(), unit: "table:threads", rows: { threads: 3 } };
    expect(parseProgress(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(parseProgress(null)).toEqual(initialProgress());
    expect(parseProgress({ unit: 7 })).toEqual(initialProgress());
  });

  it("backs off from one minute, doubling, to one hour", () => {
    expect([1, 2, 3, 6, 7, 8, 20].map(backoffMs)).toEqual([
      60_000, 120_000, 240_000, 1_920_000, 3_600_000, 3_600_000, 3_600_000,
    ]);
  });

  it("halts after ten failures in a row and clears them on a success", () => {
    const now = at("2026-11-29T10:00:00Z");
    let p = initialProgress();
    for (let n = 1; n < MAX_FAILURES; n++) {
      p = afterFailure(p, { code: "XX000", message: "boom" }, "threads", now);
      expect(p.halted).toBeNull();
      expect(p.failures).toBe(n);
      expect(p.nextAttemptAt).toBe(new Date(now.getTime() + backoffMs(n)).toISOString());
    }
    const halted = afterFailure(p, { code: null, message: "boom" }, "threads", now);
    expect(halted).toMatchObject({ halted: "failed", haltedAt: now.toISOString(), failures: 10 });
    expect(halted.lastError).toMatchObject({ step: "threads", message: "boom" });
    expect(afterSuccess(p)).toMatchObject({ failures: 0, nextAttemptAt: null, lastError: null });
  });

  it("waits for the backoff, and resumes a halt only after a later confirmation", () => {
    const now = at("2026-11-29T10:00:00Z");
    const base = initialProgress();
    expect(readiness(base, now, { confirmedAt: null, held: false })).toBe("run");
    const waiting = { ...base, nextAttemptAt: "2026-11-29T10:01:00Z" };
    expect(readiness(waiting, now, { confirmedAt: null, held: false })).toBe("wait");
    const hold = { ...base, halted: "legal_hold" as const, haltedAt: "2026-11-29T09:00:00Z" };
    expect(readiness(hold, now, { confirmedAt: null, held: false })).toBe("halted");
    expect(readiness(hold, now, { confirmedAt: at("2026-11-29T08:00:00Z"), held: false })).toBe(
      "halted",
    );
    expect(readiness(hold, now, { confirmedAt: at("2026-11-29T09:30:00Z"), held: true })).toBe(
      "halted",
    );
    expect(readiness(hold, now, { confirmedAt: at("2026-11-29T09:30:00Z"), held: false })).toBe(
      "resume",
    );
    const failed = { ...hold, halted: "failed" as const };
    expect(readiness(failed, now, { confirmedAt: at("2026-11-29T09:30:00Z"), held: false })).toBe(
      "resume",
    );
  });

  it("keeps an error's code and a bounded message, never its detail", () => {
    const err = Object.assign(new Error("x".repeat(1000)), {
      code: "23503",
      detail: "Key (id)=(secret) is still referenced",
    });
    const s = errorSummary(err);
    expect(s.code).toBe("23503");
    expect(s.message.length).toBeLessThanOrEqual(300);
    expect(JSON.stringify(s)).not.toContain("secret");
    // Drizzle wraps the Postgres error with the query and its parameters: only the cause counts.
    const wrapped = new Error("Failed query: DELETE ... params: secret-param", {
      cause: Object.assign(new Error("deadline"), { code: "57014" }),
    });
    expect(errorSummary(wrapped)).toEqual({ code: "57014", message: "deadline" });
    // Anything else: our own step errors keep their text, other errors only their class.
    expect(errorSummary(new TypeError("leaky secret"))).toEqual({
      code: null,
      message: "unexpected error (TypeError)",
    });
  });

  it("an unexpected error says why from fixed fields only, never its message (KOBE-1107)", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:9000 minio.internal"), {
      code: "ECONNREFUSED",
    });
    expect(errorSummary(refused)).toEqual({
      code: null,
      message: "unexpected error (Error: network, ECONNREFUSED)",
    });
    const kube = new KubeApiError(
      409,
      "namespace kaiju-team-secret is terminating at api.internal",
    );
    expect(errorSummary(kube).message).toBe(
      "unexpected error (KubeApiError: kubernetes, HTTP 409)",
    );
    const s3 = Object.assign(new Error("Access Denied for bucket private-bucket"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    expect(errorSummary(s3).message).toBe("unexpected error (AccessDenied: HTTP 403)");
    const wrapped = new Error("sync failed at https://host.internal/x?token=abc", {
      cause: Object.assign(new Error("timed out"), { name: "TimeoutError" }),
    });
    expect(errorSummary(wrapped).message).toBe("unexpected error (Error: timeout)");
    // A name or code that is not a plain identifier is not copied.
    const odd = Object.assign(new Error("x"), { name: "secret value here", code: "lower case" });
    expect(errorSummary(odd).message).toBe("unexpected error (Error)");
    for (const e of [refused, kube, s3, wrapped, odd]) {
      expect(errorSummary(e).message).not.toMatch(/internal|10\.1|bucket|token|secret/);
    }
  });
});
