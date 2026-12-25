import { describe, expect, it } from "vitest";
import { endingOf, endingSentence, endingStatus, MAX_ENDING_TEXT } from "./run-endings";

const RUN = "00000000-0000-4000-8000-0000000000aa";

describe("run endings as message status (KOBE-1117)", () => {
  it("maps failed and budget stops to assistant-ui's error status, Stop to cancelled", () => {
    const failed = { kind: "failed", runId: RUN, message: "The run failed.", live: true } as const;
    expect(endingStatus(failed)).toMatchObject({ type: "incomplete", reason: "error" });
    expect(endingStatus({ ...failed, kind: "budget" })).toMatchObject({ reason: "error" });
    expect(endingStatus({ ...failed, kind: "stopped" })).toMatchObject({ reason: "cancelled" });
  });

  it("keeps today's sentences and clips a long failure", () => {
    expect(endingSentence("failed", "No sandbox.")).toBe("The run failed: No sandbox.");
    expect(endingSentence("failed", undefined)).toBe("The run failed.");
    expect(endingSentence("budget", "Your budget is used up.")).toBe(
      "The run stopped after its last step: Your budget is used up.",
    );
    expect(endingSentence("stopped", "ignored")).toBe("Stopped.");
    expect(endingSentence("failed", "x".repeat(1000)).length).toBeLessThanOrEqual(
      "The run failed: ".length + MAX_ENDING_TEXT,
    );
  });

  it("reads only the whitelisted fields back, and drops values that are not codes or aliases", () => {
    const read = endingOf({
      type: "incomplete",
      reason: "error",
      error: {
        kind: "failed",
        runId: RUN,
        message: "The run failed: x",
        code: "boom\n at x (/srv/a.js:1)",
        model: "http://host.internal:9000/v1",
        stack: "Error: at /srv/a.js",
        body: '{"provider":"secret"}',
        live: false,
      },
    });
    expect(read).toEqual({ kind: "failed", runId: RUN, message: "The run failed: x", live: false });
    expect(endingOf({ type: "complete" })).toBeUndefined();
    expect(endingOf({ type: "incomplete", reason: "error", error: "text" })).toBeUndefined();
  });
});
