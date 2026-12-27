import type { RepoStatusFrame } from "@kaiju/protocol/sandbox-wire";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecentlyEndedRuns } from "../recently-ended.js";
import { RunChecks } from "../run-checks.js";
import type { ConnectionPort } from "./port.js";
import { RepoStatusIntake } from "./repo-status.js";

const recordRepoStatus = vi.fn(async () => true);
vi.mock("../../git/working-copy.js", () => ({
  recordRepoStatus: (...args: unknown[]) => recordRepoStatus(...(args as [])),
}));

const RUN = "11111111-1111-4111-8111-111111111111";
const OLD_RUN = "22222222-2222-4222-8222-222222222222";
const THREAD = "33333333-3333-4333-8333-333333333333";
const OTHER_THREAD = "44444444-4444-4444-8444-444444444444";

function report(runId: string, threadId = THREAD): RepoStatusFrame {
  return {
    v: 1,
    type: "repo.status",
    run_id: runId,
    thread_id: threadId,
    project_id: "55555555-5555-4555-8555-555555555555",
    branch: "main",
    head_sha: "a".repeat(40),
    upstream: null,
    ahead: 0,
    behind: 0,
    dirty: false,
    fetched: true,
    problem: null,
  };
}

/** A connection with one lease, the real RunChecks, and the error and violation answers seen. */
function setup() {
  const leases = new Map<string, { threadId: string; ended: boolean; compaction: boolean }>();
  leases.set(RUN, { threadId: THREAD, ended: false, compaction: false });
  const recentlyEnded = new RecentlyEndedRuns();
  const errors: { code: string; ref: string | undefined }[] = [];
  const violations: { violation: string; frameType: string }[] = [];
  const sendError = (code: string, _message: string, ref?: string) => errors.push({ code, ref });
  const checks = new RunChecks({
    leases,
    threads: new Set([THREAD]),
    recentlyEnded,
    metrics: { lateFrames: 0 } as never,
    sandboxId: "sb",
    log: { warn: () => undefined, debug: () => undefined },
    sendError,
    violate: (violation, frameType) => violations.push({ violation, frameType }),
  });
  const port = {
    ctx: { db: {} },
    target: { teamId: "t", userId: "u" },
    log: { warn: () => undefined },
  } as unknown as ConnectionPort;
  const intake = new RepoStatusIntake(port, () => true, {
    leasedHere: (runId, threadId, frameType) => checks.leasedHere(runId, threadId, frameType),
    sendError,
  });
  return { intake, leases, recentlyEnded, errors, violations };
}

describe("repo.status lease check (KOBE-1093)", () => {
  beforeEach(() => recordRepoStatus.mockClear());

  it("records a report for a run leased live on this connection", () => {
    const s = setup();
    s.intake.take(report(RUN));
    expect(recordRepoStatus).toHaveBeenCalledTimes(1);
    expect(s.errors).toEqual([]);
    expect(s.violations).toEqual([]);
  });

  it("refuses a run never leased here as a lease violation, like every run-scoped frame", () => {
    const s = setup();
    s.intake.take(report(OLD_RUN));
    expect(recordRepoStatus).not.toHaveBeenCalled();
    expect(s.violations).toEqual([{ violation: "unknown_run", frameType: "repo.status" }]);
  });

  it("refuses a leased run named with another thread", () => {
    const s = setup();
    s.intake.take(report(RUN, OTHER_THREAD));
    expect(recordRepoStatus).not.toHaveBeenCalled();
    expect(s.violations).toEqual([{ violation: "unknown_thread", frameType: "repo.status" }]);
  });

  it("keeps the one end-of-run report of an ended lease, then answers run_not_active", () => {
    const s = setup();
    s.leases.set(RUN, { threadId: THREAD, ended: true, compaction: false });
    s.intake.take(report(RUN));
    expect(recordRepoStatus).toHaveBeenCalledTimes(1);
    s.intake.take(report(RUN));
    expect(recordRepoStatus).toHaveBeenCalledTimes(1);
    expect(s.errors).toEqual([{ code: "run_not_active", ref: "repo.status" }]);
    expect(s.violations).toEqual([]);
  });

  it("treats a run this sandbox just held (recently ended, no lease) the same way", () => {
    const s = setup();
    s.recentlyEnded.add(OLD_RUN, THREAD);
    s.intake.take(report(OLD_RUN));
    s.intake.take(report(OLD_RUN));
    expect(recordRepoStatus).toHaveBeenCalledTimes(1);
    expect(s.errors).toEqual([{ code: "run_not_active", ref: "repo.status" }]);
  });
});
