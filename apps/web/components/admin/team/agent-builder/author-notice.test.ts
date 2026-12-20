import { describe, expect, it } from "vitest";
import { authorNoticeText } from "./author-notice";

const revision = (kind: "member" | "agent", userId: string, name: string | null) => ({
  rev: 4,
  author: { kind, user_id: userId, name, run_id: null },
  summary: "Tightened it",
  fields: ["prompt", "starters"],
  at: "2026-12-20T11:00:00.000Z",
  restored_from: null,
});

describe("authorNoticeText (KOBE-1031)", () => {
  it("says nothing for the viewer's own edit or no revision", () => {
    expect(authorNoticeText(null, "me")).toBeNull();
    expect(authorNoticeText(revision("member", "me", "Ada"), "me")).toBeNull();
  });

  it("names Kaiju, whose Kaiju, or the co-editor, and the fields", () => {
    expect(authorNoticeText(revision("agent", "me", "Ada"), "me")).toBe(
      "Kaiju changed Instructions, Starters: Tightened it",
    );
    expect(authorNoticeText(revision("agent", "dana", "Dana"), "me")).toBe(
      "Kaiju (Dana's) changed Instructions, Starters: Tightened it",
    );
    expect(authorNoticeText(revision("member", "dana", null), "me")).toBe(
      "A member changed Instructions, Starters: Tightened it",
    );
  });
});
