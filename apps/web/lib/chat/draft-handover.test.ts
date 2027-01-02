import { describe, expect, it, vi } from "vitest";
import { ComposerTexts, handOverDraft, type DraftStores } from "./draft-handover";

/** KOBE-940 ac-2: the second pane's new-conversation draft moves into the first pane. */
function stores(): DraftStores & { readonly moves: string[] } {
  const moves: string[] = [];
  const store = (name: string) => ({
    move: (from: string, to: string, options?: { readonly uploading?: boolean }) =>
      void moves.push(`${name}:${from}->${to}${options?.uploading === true ? " (uploading)" : ""}`),
  });
  return {
    moves,
    attachments: store("attachments"),
    mentions: store("mentions"),
    skillPicks: store("skillPicks"),
    appItems: store("appItems"),
    pagePicks: store("pagePicks"),
    drafts: store("drafts"),
  };
}

describe("handOverDraft (KOBE-940)", () => {
  it("moves every chip store and hands the text to the other draft", () => {
    const texts = new ComposerTexts();
    texts.register("new-2", () => "keep me");
    const s = stores();
    const heard = vi.fn();
    texts.subscribe(heard);
    handOverDraft(texts, s, "new-2", "new");
    expect(s.moves).toEqual([
      "attachments:new-2->new (uploading)",
      "mentions:new-2->new",
      "skillPicks:new-2->new",
      "appItems:new-2->new",
      "pagePicks:new-2->new",
      "drafts:new-2->new",
    ]);
    expect(heard).toHaveBeenCalledOnce();
    expect(texts.take("new")).toEqual({ text: "keep me" });
    expect(texts.take("new")).toBeUndefined();
  });

  it("hands an empty text when no composer shows the draft, and nothing to itself", () => {
    const texts = new ComposerTexts();
    const s = stores();
    handOverDraft(texts, s, "new-2", "new");
    expect(texts.take("new")).toEqual({ text: "" });
    handOverDraft(texts, s, "new", "new");
    expect(texts.take("new")).toBeUndefined();
  });

  it("a composer's reader stops with it, not with a newer one for the same draft", () => {
    const texts = new ComposerTexts();
    const stopOld = texts.register("new", () => "old");
    texts.register("new", () => "new");
    stopOld();
    expect(texts.read("new")).toBe("new");
  });
});
