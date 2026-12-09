import { describe, expect, it } from "vitest";
import { AttachmentStore } from "./attachments";
import type { UploadTransport } from "./uploads";

/**
 * KOBE-940: a draft handed to the other pane takes its uploads in flight with it; they finish
 * under the draft they moved to.
 */
function held() {
  const finish: ((fileId: string) => void)[] = [];
  const transport: UploadTransport = () =>
    new Promise((resolve) => {
      finish.push((fileId) =>
        resolve({ ok: true, file: { fileId } } as Awaited<ReturnType<UploadTransport>>),
      );
    });
  let n = 0;
  const store = new AttachmentStore({ teamId: "t", transport, newId: () => `f${++n}` });
  return { store, finish };
}

const file = (name: string) => new File(["x"], name, { type: "text/plain" });

describe("AttachmentStore.move with uploads in flight (KOBE-940)", () => {
  it("by default leaves uploads in flight under their draft (a failed send, KOBE-194)", () => {
    const { store } = held();
    store.add("new-2", [file("a.txt")]);
    store.move("new-2", "new");
    expect(store.get("new-2").map((f) => f.name)).toEqual(["a.txt"]);
    expect(store.get("new")).toEqual([]);
  });

  it("with uploads, moves them too, and they finish under the new draft", async () => {
    const { store, finish } = held();
    store.add("new-2", [file("a.txt")]);
    store.move("new-2", "new", { uploading: true });
    expect(store.get("new-2")).toEqual([]);
    expect(store.get("new").map((f) => f.status)).toEqual(["uploading"]);
    finish[0]?.("file-1");
    await Promise.resolve();
    await Promise.resolve();
    expect(store.get("new").map((f) => [f.status, f.fileId])).toEqual([["done", "file-1"]]);
    expect(store.get("new-2")).toEqual([]);
  });
});
