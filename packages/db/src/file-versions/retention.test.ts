import { describe, expect, it } from "vitest";
import {
  FILE_VERSION_KEEP_DAYS_KEY,
  FILE_VERSION_KEEP_VERSIONS_KEY,
  FILE_VERSION_RETENTION_DEFAULTS,
  FILE_VERSION_RETENTION_LIMITS,
  parseFileVersionRetention,
} from "./retention.js";

const rows = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe("file version retention Site settings (KOBE-876, HI5)", () => {
  it("defaults to 50 versions or 30 days", () => {
    expect(FILE_VERSION_RETENTION_DEFAULTS).toEqual({ keepVersions: 50, keepDays: 30 });
    expect(parseFileVersionRetention(rows({}))).toEqual({ keepVersions: 50, keepDays: 30 });
  });

  it("reads stored whole numbers within the limits", () => {
    expect(
      parseFileVersionRetention(
        rows({ [FILE_VERSION_KEEP_VERSIONS_KEY]: "10", [FILE_VERSION_KEEP_DAYS_KEY]: "365" }),
      ),
    ).toEqual({ keepVersions: 10, keepDays: 365 });
  });

  it("falls back to the default for a malformed or out-of-range value (keeps more, never less)", () => {
    const { keepVersions, keepDays } = FILE_VERSION_RETENTION_LIMITS;
    for (const bad of ["", "abc", "1.5", "-3", "0", " 7", "1e3", String(keepVersions.max + 1)]) {
      expect(parseFileVersionRetention(rows({ [FILE_VERSION_KEEP_VERSIONS_KEY]: bad }))).toEqual(
        FILE_VERSION_RETENTION_DEFAULTS,
      );
    }
    expect(
      parseFileVersionRetention(rows({ [FILE_VERSION_KEEP_DAYS_KEY]: String(keepDays.max + 1) })),
    ).toEqual(FILE_VERSION_RETENTION_DEFAULTS);
  });
});
