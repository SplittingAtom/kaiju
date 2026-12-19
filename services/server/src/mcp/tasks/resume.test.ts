import { describe, expect, it } from "vitest";
import { splitConnectorTaskResult } from "@kaiju/protocol";
import {
  backoffOf,
  pollIntervalOf,
  TASK_POLL_CAP_MS,
  TASK_POLL_FLOOR_MS,
  ttlOf,
} from "./limits.js";
import { resultText, resumeClientKey, resumeMessage } from "./resume.js";

/** KOBE-987: what a completed task posts, and Kaiju's bounds on the connector's timings. */
describe("resume message", () => {
  it("passes text content on and names other content", () => {
    expect(
      resultText({
        content: [
          { type: "text", text: "Build passed" },
          { type: "image", data: "…", mimeType: "image/png" },
        ],
      }),
    ).toBe("Build passed\n\n[image content omitted]");
  });

  it("falls back to structured content, then to a note", () => {
    expect(resultText({ content: [], structuredContent: { ok: true } })).toBe('{"ok":true}');
    expect(resultText({})).toBe("(The task finished without a result.)");
  });

  it("marks a tool error as failed", () => {
    const text = resumeMessage("ci", "build", {
      content: [{ type: "text", text: "no" }],
      isError: true,
    });
    expect(splitConnectorTaskResult(text)).toMatchObject({ status: "failed", text: "no" });
    expect(resumeClientKey("abc")).toBe("connector-task:abc");
  });
});

describe("limits", () => {
  it("keeps the poll interval and time-to-live within Kaiju's bounds", () => {
    expect(pollIntervalOf(100)).toBe(TASK_POLL_FLOOR_MS);
    expect(pollIntervalOf(10 * 60_000)).toBe(TASK_POLL_CAP_MS);
    expect(pollIntervalOf(undefined)).toBe(5_000);
    expect(ttlOf(null)).toBe(24 * 60 * 60_000);
    expect(ttlOf(1)).toBe(60_000);
    expect(backoffOf(5_000, 1)).toBe(10_000);
    expect(backoffOf(5_000, 9)).toBe(TASK_POLL_CAP_MS);
  });
});
