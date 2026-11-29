import { describe, expect, it } from "vitest";
import {
  MAX_VERIFY_REWINDS,
  afterVerifyFailure,
  buildSummary,
  isReservedTeamSlug,
  keepsMatch,
  rewindTarget,
  tombstoneSlug,
} from "./tombstone.js";
import { initialProgress, parseProgress, progressView, type DeletionProgress } from "./progress.js";

const ID = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const now = new Date("2026-11-29T10:00:00Z");

const atVerify = (more: Partial<DeletionProgress> = {}): DeletionProgress => ({
  ...initialProgress(),
  unit: "step:verify",
  ...more,
});

describe("the tombstone slug (KOBE-796, spec §5.14)", () => {
  it("is deleted- and the first 20 hex digits of the id, within the slug check", () => {
    const slug = tombstoneSlug(ID);
    expect(slug).toBe("deleted-0f1e2d3c4b5a69788796");
    expect(slug).toMatch(/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/);
  });

  it("refuses an id that is not a UUID", () => {
    expect(() => tombstoneSlug("not-a-uuid")).toThrow();
  });

  it("reserves the prefix for tombstones", () => {
    expect(isReservedTeamSlug("deleted-0f1e2d3c4b5a69788796")).toBe(true);
    expect(isReservedTeamSlug("deleted")).toBe(false);
    expect(isReservedTeamSlug("finance")).toBe(false);
  });
});

describe("where a failed check sends the job back (KOBE-796, spec §5.11)", () => {
  it("retries the step that owns a team table", () => {
    expect(rewindTarget("table:runs")).toEqual({ unit: "table:threads", reset: null });
    expect(rewindTarget("table:team_members")).toEqual({
      unit: "table:team_members",
      reset: null,
    });
    expect(rewindTarget("table:retention_blob_deletions")).toEqual({
      unit: "step:object-storage",
      reset: "objects",
    });
  });

  it("retries the object storage, Kubernetes or settlement step; the gateway has none", () => {
    expect(rewindTarget("objects")).toEqual({ unit: "step:object-storage", reset: "objects" });
    expect(rewindTarget("namespace")).toEqual({ unit: "step:kubernetes", reset: "kubernetes" });
    expect(rewindTarget("site:sso_access_mappings")).toEqual({
      unit: "step:settlement",
      reset: "settlement",
    });
    expect(rewindTarget("gateway")).toBeNull();
  });

  it("records the failing check, rewinds and resets the owning step's record", () => {
    const p = afterVerifyFailure(
      atVerify({
        objects: {
          phase: "done",
          root: 2,
          cursor: null,
          pass: 1,
          passDeleted: 0,
          passKept: 0,
          drained: 1,
          deleted: 2,
          kept: 0,
          keptKeys: [],
        },
      }),
      "objects",
      now,
    );
    expect(p.unit).toBe("step:object-storage");
    expect(p.objects).toBeNull();
    expect(p.verification).toEqual({ failed: "objects", attempts: 1, at: now.toISOString() });
  });

  it(`stays at the verification after ${MAX_VERIFY_REWINDS} failures, so failures add up to a halt`, () => {
    let p = atVerify();
    for (let n = 1; n <= MAX_VERIFY_REWINDS; n++) {
      p = afterVerifyFailure({ ...p, unit: "step:verify" }, "table:runs", now);
      expect(p.unit, `attempt ${n}`).toBe("table:threads");
    }
    p = afterVerifyFailure({ ...p, unit: "step:verify" }, "table:runs", now);
    expect(p.unit).toBe("step:verify");
    expect(p.verification?.attempts).toBe(MAX_VERIFY_REWINDS + 1);
  });

  it("shows the failing check in the progress view", () => {
    const p = afterVerifyFailure(atVerify(), "gateway", now);
    const view = progressView(JSON.parse(JSON.stringify(p)), null);
    expect(view.verification).toEqual({
      failedCheck: "gateway",
      attempts: 1,
      at: now.toISOString(),
    });
    expect(view.step).toBe("verify");
  });
});

describe("the tombstone summary (KOBE-796, spec §5.14, Q7)", () => {
  it("carries counts, rows per step, objects, bytes, spend and tokens by month, activity and settlement", () => {
    const p = parseProgress(
      JSON.parse(
        JSON.stringify(
          atVerify({
            rows: { memberships: 3, threads: 10, "object-storage": 2 },
            objects: {
              phase: "done",
              root: 2,
              cursor: null,
              pass: 1,
              passDeleted: 0,
              passKept: 1,
              drained: 4,
              deleted: 6,
              kept: 1,
              keptKeys: ["skills/teams/x/abc/1"],
            },
            snapshot: {
              takenAt: "2026-11-01T00:00:00.000Z",
              counts: {
                members: 3,
                threads: 7,
                projects: 1,
                files: 2,
                agents: 1,
                skills: 2,
                schedules: 1,
                connectors: 1,
              },
              bytes: 4096,
              spendByMonth: [
                { month: "2026-09", costUsd: 1.25, tokens: 1000 },
                { month: "2026-10", costUsd: 0.5, tokens: 250 },
              ],
              firstActivityAt: "2026-09-02T08:00:00.000Z",
              lastActivityAt: "2026-10-30T17:00:00.000Z",
            },
            settlement: {
              phase: "done",
              proposalsWithdrawn: 2,
              proposalsKept: 1,
              submissionsWithdrawn: 1,
              grantsRevoked: 1,
              grantsLeftToLapse: 0,
              mappingsDeleted: 1,
              pointersCleared: 2,
            },
          }),
        ),
      ),
    );
    expect(buildSummary(p)).toEqual({
      counts: {
        members: 3,
        threads: 7,
        projects: 1,
        files: 2,
        agents: 1,
        skills: 2,
        schedules: 1,
        connectors: 1,
      },
      rows: { memberships: 3, threads: 10, "object-storage": 2 },
      rowsTotal: 15,
      objects: { deleted: 10, kept: 1 },
      bytes: 4096,
      spendByMonth: [
        { month: "2026-09", costUsd: 1.25, tokens: 1000 },
        { month: "2026-10", costUsd: 0.5, tokens: 250 },
      ],
      spend: { costUsd: 1.75, tokens: 1250 },
      firstActivityAt: "2026-09-02T08:00:00.000Z",
      lastActivityAt: "2026-10-30T17:00:00.000Z",
      settlement: {
        proposalsWithdrawn: 2,
        proposalsKept: 1,
        submissionsWithdrawn: 1,
        grantsRevoked: 1,
        grantsLeftToLapse: 0,
        mappingsDeleted: 1,
        pointersCleared: 2,
      },
    });
  });

  it("still writes what it knows when the snapshot is missing (a deletion started by an older build)", () => {
    const s = buildSummary(atVerify({ rows: { threads: 1 } }));
    expect(s).toMatchObject({
      counts: null,
      rowsTotal: 1,
      bytes: null,
      spendByMonth: [],
      spend: { costUsd: 0, tokens: 0 },
      firstActivityAt: null,
      lastActivityAt: null,
    });
  });
});

describe("review g167 (KOBE-796)", () => {
  const objectsDone = {
    phase: "done" as const,
    root: 2,
    cursor: null,
    pass: 1,
    passDeleted: 0,
    passKept: 0,
    drained: 3,
    deleted: 4,
    kept: 0,
    keptKeys: [],
  };

  it("carries a rewound step's counts into the summary (L1)", () => {
    const settled = {
      phase: "done" as const,
      proposalsWithdrawn: 2,
      proposalsKept: 1,
      submissionsWithdrawn: 1,
      grantsRevoked: 1,
      grantsLeftToLapse: 0,
      mappingsDeleted: 1,
      pointersCleared: 2,
    };
    let p = afterVerifyFailure(
      atVerify({ objects: objectsDone, settlement: settled }),
      "objects",
      now,
    );
    expect(p.objects).toBeNull();
    p = afterVerifyFailure({ ...p, unit: "step:verify" }, "site:user_last_teams", now);
    expect(p.settlement).toBeNull();
    // The re-runs find nothing more.
    const rerun = {
      ...p,
      objects: { ...objectsDone, drained: 0, deleted: 0 },
      settlement: {
        ...settled,
        proposalsWithdrawn: 0,
        submissionsWithdrawn: 0,
        grantsRevoked: 0,
        mappingsDeleted: 0,
        pointersCleared: 0,
      },
    };
    const s = buildSummary(parseProgress(JSON.parse(JSON.stringify(rerun))));
    expect(s.objects.deleted).toBe(7);
    expect(s.settlement).toMatchObject({
      proposalsWithdrawn: 2,
      proposalsKept: 1,
      submissionsWithdrawn: 1,
      grantsRevoked: 1,
      mappingsDeleted: 1,
      pointersCleared: 2,
    });
  });

  it("keeps a snapshot with a negative spend month, and flags one it cannot read (L3)", () => {
    const snapshot = {
      takenAt: now.toISOString(),
      counts: {
        members: 1,
        threads: 0,
        projects: 0,
        files: 0,
        agents: 0,
        skills: 0,
        schedules: 0,
        connectors: 0,
      },
      bytes: 0,
      spendByMonth: [{ month: "2026-10", costUsd: -0.25, tokens: 0 }],
      firstActivityAt: null,
      lastActivityAt: null,
    };
    const ok = parseProgress({ ...atVerify(), snapshot });
    expect(ok.snapshot?.spendByMonth[0]?.costUsd).toBe(-0.25);
    expect(ok.snapshotUnreadable).toBe(false);
    const bad = parseProgress({ ...atVerify(), snapshot: { ...snapshot, bytes: "lots" } });
    expect(bad.snapshot).toBeNull();
    expect(bad.snapshotUnreadable).toBe(true);
    // Flagged for good once written back, and in the summary.
    expect(parseProgress(JSON.parse(JSON.stringify(bad))).snapshotUnreadable).toBe(true);
    expect(buildSummary(bad).snapshotUnreadable).toBe(true);
  });
});

describe("objects left on purpose must be the ones the object storage step recorded (review g167 L2)", () => {
  const recorded = { kept: 2, keptKeys: ["p/teams/x/marker/", "p/teams/x/skills/a"] };

  it("accepts the recorded keeps", () => {
    expect(
      keepsMatch({ odd: ["p/teams/x/marker/"], referenced: ["p/teams/x/skills/a"], recorded }),
    ).toBe(true);
    expect(keepsMatch({ odd: [], referenced: [], recorded: null })).toBe(true);
  });

  it("refuses more keeps than recorded, or an odd key the step never reported", () => {
    expect(
      keepsMatch({
        odd: ["p/teams/x/marker/", "p/teams/x//late"],
        referenced: ["p/teams/x/skills/a"],
        recorded,
      }),
    ).toBe(false);
    expect(keepsMatch({ odd: ["p/teams/x//late"], referenced: [], recorded })).toBe(false);
    expect(keepsMatch({ odd: ["p/teams/x//late"], referenced: [], recorded: null })).toBe(false);
  });

  it("cannot check the names once the recorded sample was cut at its limit, only the count", () => {
    const many = { kept: 25, keptKeys: Array.from({ length: 20 }, (_, i) => `k${i}`) };
    expect(keepsMatch({ odd: ["unlisted/"], referenced: [], recorded: many })).toBe(true);
  });
});
