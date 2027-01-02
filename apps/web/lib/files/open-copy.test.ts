import { expect, it, vi } from "vitest";
import type { FilesApi } from "./api";
import { EditDraftStore } from "./editor-state";
import { openCopy } from "./open-copy";

it("a copy whose own tab has unsaved text is not opened over it (KOBE-1206)", async () => {
  const drafts = new EditDraftStore();
  drafts.set("a.md", { text: "typed since", baseSha256: "a" });
  drafts.set("b.md", { text: "theirs", baseSha256: "b" });
  const onOpenPath = vi.fn((to: string) => void drafts.move("a.md", to));
  const api = { read: () => Promise.resolve({ ok: true }) } as unknown as FilesApi;
  const copy = { api, drafts, path: "a.md", to: "b.md", text: "saved", sha256: "c", onOpenPath };
  expect(await openCopy(copy)).toBe(false);
  expect(onOpenPath).not.toHaveBeenCalled();
  expect(drafts.get("a.md")).toEqual({ text: "typed since", baseSha256: "a" });
  expect(await openCopy({ ...copy, to: "c.md" })).toBe(true);
  expect(drafts.get("c.md")).toEqual({ text: "typed since", baseSha256: "c" });
  expect(drafts.get("b.md")?.text).toBe("theirs");
});
