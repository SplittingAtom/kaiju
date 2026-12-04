import { describe, expect, it } from "vitest";
import {
  FILE_VERSION_MAX_BYTES,
  fileVersionFrameQuerySchema,
  fileVersionRestoreBodySchema,
  fileVersionsResponseSchema,
} from "./index.js";

const ID = "3f2c1d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const SHA = "a".repeat(64);

describe("file versions (KOBE-877)", () => {
  const version = {
    id: ID,
    version: 2,
    origin: "proposal_commit",
    created_at: "2026-12-04T10:00:00.000Z",
    sha256: SHA,
    size_bytes: 12,
    size_change: -3,
    summary: "Fix the opening hours",
    thread_id: ID,
    run_id: ID,
  };

  it("lists versions with origin, size change and the proposal's conversation", () => {
    const ok = fileVersionsResponseSchema.safeParse({ path: "a.html", versions: [version] });
    expect(ok.success).toBe(true);
    const first = { ...version, version: 1, size_change: null, origin: "before_review" };
    expect(
      fileVersionsResponseSchema.safeParse({ path: "a.html", versions: [first] }).success,
    ).toBe(true);
    const bad = { ...version, origin: "agent_write" };
    expect(fileVersionsResponseSchema.safeParse({ path: "a.html", versions: [bad] }).success).toBe(
      false,
    );
  });

  it("restores against the open version, or with no file", () => {
    expect(fileVersionRestoreBodySchema.safeParse({ base_sha256: SHA }).success).toBe(true);
    expect(fileVersionRestoreBodySchema.safeParse({}).success).toBe(true);
    expect(fileVersionRestoreBodySchema.safeParse({ base_sha256: SHA, x: 1 }).success).toBe(false);
  });

  it("frames a version only with the team named, nothing else", () => {
    expect(fileVersionFrameQuerySchema.safeParse({ version: ID, team: ID }).success).toBe(true);
    expect(fileVersionFrameQuerySchema.safeParse({ version: ID }).success).toBe(false);
    expect(
      fileVersionFrameQuerySchema.safeParse({ version: ID, team: ID, path: "a" }).success,
    ).toBe(false);
    expect(FILE_VERSION_MAX_BYTES).toBe(1024 * 1024);
  });
});
