import { describe, expect, it, vi } from "vitest";
import {
  EditDraftStore,
  FileReviewStore,
  proposalFromEvent,
  type ProposalView,
} from "./editor-state";

const SHA = "a".repeat(64);
const proposal: ProposalView = {
  toolCallId: "call-1",
  path: "notes.md",
  baseSha256: SHA,
  content: "new\n",
  summary: "Rewrites the note",
};

describe("unsaved edits (KOBE-463)", () => {
  it("keeps a draft per path with the version it was based on, and says when any is unsaved", () => {
    const store = new EditDraftStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.hasAny()).toBe(false);
    store.set("notes.md", { text: "draft", baseSha256: SHA });
    expect(store.get("notes.md")).toEqual({ text: "draft", baseSha256: SHA });
    expect(store.hasAny()).toBe(true);
    const before = store.get("notes.md");
    store.set("notes.md", { text: "draft", baseSha256: SHA });
    expect(store.get("notes.md")).toBe(before); // unchanged: no new snapshot
    store.clear("notes.md");
    expect(store.get("notes.md")).toBeUndefined();
    expect(store.hasAny()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("gives one snapshot of every draft until one changes (the tabs' unsaved dots, KOBE-1132)", () => {
    const store = new EditDraftStore();
    const empty = store.snapshot();
    expect(store.snapshot()).toBe(empty);
    store.set("notes.md", { text: "x", baseSha256: SHA });
    const one = store.snapshot();
    expect(one).not.toBe(empty);
    expect([...one.keys()]).toEqual(["notes.md"]);
    expect(store.snapshot()).toBe(one);
  });

  it("moves a draft with its file (rename) and drops it when the file is gone", () => {
    const store = new EditDraftStore();
    store.set("a/notes.md", { text: "x", baseSha256: SHA });
    store.move("a", "b");
    expect(store.get("b/notes.md")?.text).toBe("x");
    expect(store.get("a/notes.md")).toBeUndefined();
  });

  it("never merges two drafts: the moved one stays, also in a folder and when told again (KOBE-1206)", () => {
    const store = new EditDraftStore();
    const draft = (text: string) => ({ text, baseSha256: SHA });
    store.set("a/plan.md", draft("mine"));
    store.set("a/todo.md", draft("todo"));
    store.set("b/plan.md", draft("theirs"));
    expect([...store.move("a", "b")]).toEqual(["a/plan.md"]);
    const texts = () => Object.fromEntries([...store.snapshot()].map(([p, d]) => [p, d.text]));
    const all = { "a/plan.md": "mine", "b/todo.md": "todo", "b/plan.md": "theirs" };
    expect(texts()).toEqual(all);
    expect([store.stayed("a/plan.md"), store.stayed("b/plan.md")]).toEqual([true, false]);
    // The change stream names the same move after the other draft was saved.
    store.clear("b/plan.md");
    expect([...store.move("a/plan.md", "b/plan.md")]).toEqual(["a/plan.md"]);
    expect(store.get("b/plan.md")).toBeUndefined();
    store.clear("a/plan.md");
    store.set("a/plan.md", draft("new"));
    expect(store.move("a/plan.md", "b/plan.md").size).toBe(0);
    expect(store.get("b/plan.md")?.text).toBe("new");
  });
});

describe("proposals under review", () => {
  it("one review per file; the newest Review wins and the outcome is remembered per call", () => {
    const store = new FileReviewStore();
    store.start(proposal);
    expect(store.reviewOf("notes.md")).toBe(proposal);
    const second = { ...proposal, toolCallId: "call-2" };
    store.start(second);
    expect(store.reviewOf("notes.md")).toBe(second);
    store.finish("notes.md", "committed");
    expect(store.reviewOf("notes.md")).toBeUndefined();
    expect(store.outcomeOf("call-2")).toBe("committed");
    expect(store.outcomeOf("call-1")).toBeUndefined();
  });

  it("reads the stream's snake_case payload as the same view the list route gives", () => {
    expect(
      proposalFromEvent({
        tool_call_id: "call-1",
        path: "notes.md",
        base_sha256: SHA,
        content: "new\n",
        summary: "Rewrites the note",
      }),
    ).toEqual(proposal);
  });
});
