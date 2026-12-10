// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { memoryTabOf } from "./tabs";
import {
  describePreviewError,
  formatBytes,
  hiddenText,
  previewBody,
  stashPrompt,
  takePrompt,
  workbenchHref,
} from "./workbench-api";

/** KOBE-958: the Workbench's request body, words and the hand-over from an answer. */

afterEach(() => window.sessionStorage.clear());

describe("previewBody", () => {
  it("writes the route's snake_case and leaves out what is unset", () => {
    expect(previewBody({ prompt: "hi" })).toEqual({ prompt: "hi" });
    expect(
      previewBody({
        prompt: "hi",
        viewpoint: { kind: "member", userId: "u1" },
        agent: { scope: "team", id: "a1" },
        projectId: "p1",
        sourceRunId: "r1",
        budgetKib: 4,
        waitForVectors: true,
        workspaceId: "w1",
        siteLayersOnly: true,
      }),
    ).toEqual({
      prompt: "hi",
      viewpoint: { kind: "member", user_id: "u1" },
      agent: { scope: "team", id: "a1" },
      project_id: "p1",
      source_run_id: "r1",
      budget_kib: 4,
      wait_for_vectors: true,
      workspace_id: "w1",
      site_layers_only: true,
    });
    expect(previewBody({ prompt: "hi", viewpoint: { kind: "all_members" } })).toEqual({
      prompt: "hi",
      viewpoint: { kind: "all_members" },
    });
  });
});

describe("words", () => {
  it("formats bytes", () => {
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(16 * 1024)).toBe("16 KiB");
  });

  it("counts what a shared view hides (MW-7)", () => {
    expect(hiddenText(null)).toBeNull();
    expect(hiddenText({ personalMemories: 0, portableMemories: 0, personalNotes: 0 })).toBe(
      "No personal memories hidden.",
    );
    expect(hiddenText({ personalMemories: 1, portableMemories: 0, personalNotes: 1 })).toBe(
      "1 personal memory, 1 personal note hidden. Members see their own in My memory › Workbench.",
    );
  });

  it("words the refusals, the server's sentence otherwise", () => {
    expect(describePreviewError({ status: 404, code: "member_not_found", message: "x" })).toBe(
      "That member was not found in this workspace.",
    );
    expect(describePreviewError({ status: 400, code: "invalid_request", message: "Bad." })).toBe(
      "Bad.",
    );
  });
});

describe("Why these memories? hand-over (MW-9)", () => {
  it("opens the Workbench tab with the run and keeps the prompt out of the address", () => {
    const href = workbenchHref("r-1");
    expect(href).toBe("/me/memory?tab=workbench&run=r-1");
    expect(memoryTabOf(new URL(href, "http://x").search)).toBe("workbench");
    stashPrompt("r-1", "what did we decide?");
    expect(takePrompt("r-1")).toBe("what did we decide?");
    expect(takePrompt("r-2")).toBeNull();
  });
});
