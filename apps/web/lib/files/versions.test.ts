import { describe, expect, it } from "vitest";
import type { FileVersionView } from "./api";
import { compareOrder, sizeChangeText, versionOrigin } from "./versions";

const v = (
  version: number,
  origin: FileVersionView["origin"] = "member_save",
): FileVersionView => ({
  id: `id-${version}`,
  version,
  origin,
  createdAt: "2026-12-04T10:00:00.000Z",
  sha256: "a".repeat(64),
  sizeBytes: 10,
  sizeChange: null,
  summary: null,
  threadId: null,
  runId: null,
});

describe("file history labels (KOBE-877)", () => {
  it("names what made each version", () => {
    expect(versionOrigin(v(1, "before_review"))).toBe("Before review");
    expect(versionOrigin(v(2, "member_save"))).toBe("You saved");
    expect(versionOrigin(v(3, "proposal_commit"))).toBe("You committed the agent's proposal");
    expect(versionOrigin(v(4, "restore"))).toBe("You restored an earlier version");
  });

  it("says the size change", () => {
    expect(sizeChangeText(null)).toBe("First version");
    expect(sizeChangeText(0)).toBe("No size change");
    expect(sizeChangeText(1)).toBe("+1 byte");
    expect(sizeChangeText(-1200)).toBe("−1,200 bytes");
  });

  it("compares the newer version against the older, whichever was chosen first", () => {
    expect(compareOrder(v(2), v(5))).toEqual({ newer: v(5), older: v(2) });
    expect(compareOrder(v(5), v(2))).toEqual({ newer: v(5), older: v(2) });
  });
});
