import { describe, expect, it, vi } from "vitest";
import { AttachmentStore } from "./attachments";
import { AppItemStore } from "../apps/app-items";
import { MentionStore } from "./mentions";
import { NewDraftStore } from "./new-drafts";
import { PagePickStore } from "./page-picks";
import { SkillPickStore } from "./skill-picks";
import { returnChips, ComposerTexts, handOverDraft, type DraftStores } from "./draft-handover";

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
    drafts: { ...store("drafts"), setAside: () => undefined },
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

  describe("while the other draft is being sent (KOBE-1210)", () => {
    const sending = async (work: (s: ReturnType<typeof real>, key: () => string) => void) => {
      const s = real();
      s.mentions.addChip("new", "both.md");
      s.mentions.addChip("new", "first.md");
      s.skillPicks.set("new", "charts");
      s.mentions.addChip("new-2", "both.md");
      s.skillPicks.set("new-2", "charts");
      await s.drafts.follow("new", async (at) => {
        handOverDraft(new ComposerTexts(), s, "new-2", "new");
        expect(at.onScreen).toBe("new");
        work(s, () => at.key);
      });
    };
    const real = () => ({
      attachments: new AttachmentStore({ teamId: "t", transport: () => new Promise(() => {}) }),
      mentions: new MentionStore(),
      skillPicks: new SkillPickStore(),
      appItems: new AppItemStore(),
      pagePicks: new PagePickStore(),
      drafts: new NewDraftStore(),
    });

    it("sent: the same file mentioned and the same skill picked in the other one stay", () =>
      sending((s, key) => {
        s.mentions.settleSent(key(), ["both.md", "first.md"], "");
        s.skillPicks.clearSent(key(), "charts");
        expect(s.mentions.chips("new")).toEqual(["both.md"]);
        expect(s.skillPicks.get("new")).toBe("charts");
        expect(s.mentions.chips(key())).toEqual([]);
      }));

    it("refused: its chips come beside the other one's", () =>
      sending((s, key) => {
        returnChips(s, key(), "new");
        expect(s.mentions.chips("new")).toEqual(["both.md", "first.md"]);
        expect(s.skillPicks.get("new")).toBe("charts");
      }));
  });
});
