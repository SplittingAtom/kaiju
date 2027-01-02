import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT, NewDraftStore } from "./new-drafts";

/** KOBE-1209: what each pane's new conversation starts with, until it exists. */
describe("NewDraftStore", () => {
  const filled = () => {
    const drafts = new NewDraftStore();
    drafts.setProject("new", "p1");
    drafts.setFolder("new", "a", true);
    drafts.setFolder("new-2", "b", false);
    return drafts;
  };

  it("keeps the panes apart: ending or sending one leaves the other", () => {
    const drafts = filled();
    drafts.end("new");
    expect(drafts.get("new")).toBe(EMPTY_DRAFT);
    drafts.send("new").created("t1", () => true);
    drafts.arrived("new", "t1");
    expect(drafts.get("new-2")).toMatchObject({ removed: ["b"], sending: false });
  });

  it("locks a draft while it is sent, and ends it once its conversation is on screen", () => {
    const drafts = filled();
    const sent = drafts.send("new");
    drafts.setFolder("new", "a", false);
    drafts.setProject("new", null);
    expect(drafts.get("new")).toMatchObject({ projectId: "p1", added: ["a"], sending: true });
    sent.created("t1", () => true);
    drafts.end("new", "t1");
    expect(drafts.get("new").added).toEqual(["a"]);
    drafts.arrived("new", "t1");
    expect(drafts.get("new")).toBe(EMPTY_DRAFT);
  });

  it("a refusal unlocks the draft and says why; a folder that is gone is forgotten", () => {
    const drafts = filled();
    expect(drafts.send("new").refused({ folders: "Why." })).toBe(true);
    drafts.keepOnly(new Set(["b"]));
    expect(drafts.get("new")).toMatchObject({
      projectId: "p1",
      added: [],
      folderIssue: "Why.",
      sending: false,
    });
  });

  it("a refusal changes nothing once the member has left that draft", () => {
    const drafts = filled();
    const first = drafts.send("new");
    drafts.end("new");
    drafts.setFolder("new", "c", true);
    expect(first.refused({ folders: "Why." })).toBe(false);
    expect(drafts.get("new")).toMatchObject({ added: ["c"], folderIssue: null });
    const second = drafts.send("new");
    first.created("t1", () => true);
    drafts.arrived("new", "t1");
    expect(drafts.get("new").sending).toBe(true);
    expect(second.refused()).toBe(true);
  });

  it("moves to the other pane as it is, also while it is sent", () => {
    const drafts = filled();
    const sent = drafts.send("new-2");
    drafts.move("new-2", "new");
    expect(drafts.get("new-2")).toBe(EMPTY_DRAFT);
    expect(drafts.get("new")).toMatchObject({ projectId: null, removed: ["b"], sending: true });
    expect(sent.refused({ folders: "Why." })).toBe(true);
    expect(drafts.get("new").folderIssue).toBe("Why.");
    drafts.move("new-2", "new"); // the other pane's empty draft replaces this one too
    expect(drafts.get("new")).toBe(EMPTY_DRAFT);
  });

  it("ends with its pane; one being sent then ends once it is created, or keeps its refusal", () => {
    const drafts = filled();
    drafts.close("new");
    expect(drafts.get("new")).toBe(EMPTY_DRAFT);
    for (const leave of ["close", "move"] as const) {
      const key = leave === "close" ? "new-2" : "new";
      const go = () => (leave === "close" ? drafts.close("new-2") : drafts.move("new-2", "new"));
      drafts.end("new-2");
      drafts.setFolder("new-2", "b", false);
      const made = drafts.send("new-2");
      go();
      expect(drafts.get(key).sending).toBe(true);
      made.created("t1", () => false);
      expect(drafts.get(key)).toBe(EMPTY_DRAFT);
      drafts.setFolder("new-2", "b", false);
      const refused = drafts.send("new-2");
      go();
      expect(refused.refused()).toBe(true);
      expect(drafts.get(key)).toMatchObject({ removed: ["b"], sending: false });
    }
  });

  it("is sent with the marked folders on screen at that moment", () => {
    const drafts = new NewDraftStore();
    expect(drafts.send("new").marked).toBeUndefined();
    drafts.sawMarked(["a"]);
    const sent = drafts.send("new");
    drafts.sawMarked(["a", "b"]);
    expect(sent.marked).toEqual(["a"]);
  });
});
