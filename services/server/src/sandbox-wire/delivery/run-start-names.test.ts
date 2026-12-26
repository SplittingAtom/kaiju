import { describe, expect, it, vi } from "vitest";
import { logStateFolder } from "../frames/hello.js";

const SEED = "0b5e1f3a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

describe("hello.state_folder (KOBE-827)", () => {
  it("notes a move, and warns when the old folder needs a person", () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    logStateFolder(log, SEED, { outcome: "moved" });
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ sandbox_id: SEED, state_folder: "moved" }),
      expect.any(String),
    );
    for (const outcome of ["conflict", "failed", "not_a_folder"] as const) {
      logStateFolder(log, SEED, { outcome, ...(outcome === "failed" ? { code: "EACCES" } : {}) });
    }
    expect(log.warn).toHaveBeenCalledTimes(3);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ state_folder: "failed", code: "EACCES" }),
      expect.stringContaining("needs a person"),
    );
  });
});
