import { describe, expect, it } from "vitest";
import { forkOrigin, forkPointExcerpt, forkPointOf } from "./fork";
import type { Projection } from "./tree";
import type { ThreadSummary } from "./types";

const summary = (over: Partial<ThreadSummary>): ThreadSummary => ({
  threadId: "t",
  title: "Fork",
  status: "idle",
  ownerUserId: "u",
  projectId: null,
  agentId: null,
  agentVersion: null,
  sharedToProject: false,
  leafEntryId: null,
  lastActivityAt: "2026-10-14T10:00:00.000Z",
  createdAt: "2026-10-14T10:00:00.000Z",
  deletedAt: null,
  purgeAfter: null,
  ...over,
});

describe("forkPointOf (KOBE-216)", () => {
  it("forks a prompt at the entry before it, with the prompt as the draft", () => {
    expect(
      forkPointOf({ kind: "user", entryId: "u2", parentEntryId: "a1", text: "q", pending: false }),
    ).toEqual({ entryId: "a1", draft: "q" });
  });

  it("forks an answer at its last entry", () => {
    expect(forkPointOf({ kind: "assistant", entryIds: ["a1", "t1", "a2"], live: false })).toEqual({
      entryId: "a2",
    });
  });

  it("offers nothing while pending or live, or for a prompt with nothing above it", () => {
    expect(
      forkPointOf({
        kind: "user",
        entryId: undefined,
        parentEntryId: "a1",
        text: "",
        pending: true,
      }),
    ).toBeUndefined();
    expect(
      forkPointOf({ kind: "user", entryId: "u1", parentEntryId: null, text: "q", pending: false }),
    ).toBeUndefined();
    expect(forkPointOf({ kind: "assistant", entryIds: ["a1"], live: true })).toBeUndefined();
    expect(forkPointOf(undefined)).toBeUndefined();
  });
});

describe("forkOrigin (KOBE-216 ac-3, ac-6)", () => {
  it("names a source the viewer may open", () => {
    const origin = forkOrigin(
      summary({ forkedFromThreadId: "s", forkedFromTitle: null, forkedAtEntryId: "a1" }),
    );
    expect(origin).toEqual({ kind: "source", threadId: "s", title: null, at: "a1" });
  });

  it("stays neutral without a source, and is null for a thread that is not a fork", () => {
    const hidden = forkOrigin(summary({ forkedFromThreadId: null, forkedAtEntryId: "a1" }));
    expect(hidden).toEqual({ kind: "hidden", at: "a1" });
    expect(forkOrigin(summary({}))).toBeNull();
  });
});

/** KOBE-1113 (TL3): the fork point's excerpt, plain text cut to a length. */
function projectionWith(content: unknown, entry = "e1"): Projection {
  return {
    items: [{ parentId: null, message: { id: "m1", role: "user", content }, deps: [] }],
    headId: "m1",
    nodeOfEntry: new Map([[entry, "m1"]]),
    lastEntryOfNode: new Map(),
    loaded: new Set(),
  } as unknown as Projection;
}

describe("forkPointExcerpt (KOBE-1113)", () => {
  it("returns a short message whole, with whitespace collapsed", () => {
    expect(forkPointExcerpt(projectionWith("Redo   Q3\nnumbers"), "e1")).toBe("Redo Q3 numbers");
  });
  it("cuts a long message to the length, with an ellipsis", () => {
    const out = forkPointExcerpt(projectionWith("word ".repeat(40)), "e1", 48);
    expect(out).not.toBeNull();
    expect(out?.length).toBeLessThanOrEqual(48);
    expect(out?.endsWith("…")).toBe(true);
  });
  it("reads the text parts of structured content only", () => {
    const content = [
      { type: "text", text: "first" },
      { type: "image", image: "data:x" },
      { type: "text", text: "second" },
    ];
    expect(forkPointExcerpt(projectionWith(content), "e1")).toBe("first second");
  });
  it("drops markdown syntax and keeps the words", () => {
    const md = "## Heading\n**bold** and _it_ with [a link](https://x.test/p) and `code`\n- item";
    expect(forkPointExcerpt(projectionWith(md), "e1", 200)).toBe(
      "Heading bold and it with a link and code item",
    );
  });
  it("is null with no fork point, an unloaded entry or no text", () => {
    expect(forkPointExcerpt(projectionWith("x"), null)).toBeNull();
    expect(forkPointExcerpt(projectionWith("x"), "other")).toBeNull();
    expect(forkPointExcerpt(projectionWith("  "), "e1")).toBeNull();
  });
});
