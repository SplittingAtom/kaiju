import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import { sharedFilesFrameSchema, type SharedFilesResultFrame } from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it, vi } from "vitest";
import { PushPathError } from "../workspace/sync.js";
import { MAX_PENDING_SHARED_FILES_PER_THREAD, SharedFilesBroker } from "./shared-files-broker.js";

/** KOBE-1211. */
const THREAD = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
const RUN = "6c7d8e9f-0a1b-4c2d-9e3f-4a5b6c7d8e9f";
type Request = Extract<KaijuToolsRequest, { op: "shared.files" }>;
const head = { op: "shared.files", tool_call_id: "c1" } as const;
const common = { folder: "/workspace/projects/research", message: "Update" };
const save = (id = "kt_1"): Request => ({
  ...head,
  id,
  tool: "save_shared_files",
  input: { ...common, files: [{ path: "a.md", from: "drafts/a.md" }] },
});
const remove = (id = "kt_1"): Request => ({
  ...head,
  id,
  tool: "delete_shared_files",
  input: { ...common, files: [{ path: "a.md", base_sha256: "a".repeat(64) }] },
});

function setup(over: { push?: () => Promise<unknown>; pull?: () => Promise<unknown> } = {}) {
  const order: string[] = [];
  const frames: { request_id: string }[] = [];
  const replies: KaijuToolsResponse[] = [];
  const broker = new SharedFilesBroker({
    send: (frame) => {
      order.push("send");
      frames.push(sharedFilesFrameSchema.parse(frame));
      return true;
    },
    push: async () => {
      order.push("push");
      await over.push?.();
    },
    pull: async () => {
      order.push("pull");
      await over.pull?.();
    },
  });
  const reply = (r: KaijuToolsResponse) => {
    order.push("reply");
    replies.push(r);
  };
  return { broker, order, frames, replies, reply };
}
const saved = (request_id: string): SharedFilesResultFrame => ({
  v: 1,
  type: "shared_files.result",
  request_id,
  ok: true,
  op: "shared_files",
  outcome: { status: "saved", seq: 3, files: 1 },
});
const refused = (request_id: string, code: string): SharedFilesResultFrame => ({
  v: 1,
  type: "shared_files.result",
  request_id,
  ok: false,
  error: { code, message: "no" },
});

describe("SharedFilesBroker (KOBE-1211)", () => {
  it("pushes before a save, and pulls the new version before answering", async () => {
    const t = setup();
    t.broker.request(THREAD, RUN, save(), t.reply);
    await vi.waitFor(() => expect(t.frames).toHaveLength(1));
    expect(t.frames[0]).toMatchObject({ run_id: RUN, thread_id: THREAD, tool_call_id: "c1" });
    expect(t.broker.onResult(saved(t.frames[0]?.request_id ?? ""))).toBe(true);
    await vi.waitFor(() => expect(t.replies).toHaveLength(1));
    expect(t.order).toEqual(["push", "send", "pull", "reply"]);
    expect(t.replies[0]).toMatchObject({ id: "kt_1", ok: true, outcome: { seq: 3 } });
    expect(t.broker.onResult(saved(t.frames[0]?.request_id ?? ""))).toBe(false);
  });

  it("pulls after a refusal because a file changed, and not after another one", async () => {
    for (const [code, pulls] of [
      ["changed", 1],
      ["not_allowed", 0],
    ] as const) {
      const t = setup({ pull: () => Promise.reject(new Error("offline")) });
      t.broker.request(THREAD, RUN, remove(), t.reply);
      await vi.waitFor(() => expect(t.frames).toHaveLength(1));
      t.broker.onResult(refused(t.frames[0]?.request_id ?? "", code));
      await vi.waitFor(() => expect(t.replies).toHaveLength(1));
      // A delete has nothing of its own to push; a failed pull never hides the answer.
      expect(t.order).not.toContain("push");
      expect(t.order.filter((o) => o === "pull")).toHaveLength(pulls);
      expect(t.replies[0]).toMatchObject({ ok: false, error: { code } });
    }
  });

  it("sends nothing when the push failed or the run ended meanwhile", async () => {
    const failed = setup({ push: () => Promise.reject(new PushPathError("too large")) });
    failed.broker.request(THREAD, RUN, save(), failed.reply);
    await vi.waitFor(() => expect(failed.replies).toHaveLength(1));
    expect(failed.replies[0]).toMatchObject({
      error: { code: "not_synced", message: "too large" },
    });

    let finish = () => {};
    const ended = setup({ push: () => new Promise<void>((resolve) => (finish = resolve)) });
    ended.broker.request(THREAD, RUN, save(), ended.reply);
    await vi.waitFor(() => expect(ended.order).toEqual(["push"]));
    ended.broker.failRun(RUN, "run ended");
    finish();
    await Promise.resolve();
    expect(ended.replies).toHaveLength(1);
    expect(failed.frames.length + ended.frames.length).toBe(0);
  });

  it("refuses without a run and past its cap", () => {
    const t = setup();
    t.broker.request(THREAD, undefined, save(), t.reply);
    expect(t.replies[0]).toMatchObject({ error: { code: "not_allowed" } });
    for (let i = 0; i <= MAX_PENDING_SHARED_FILES_PER_THREAD; i++) {
      t.broker.request(THREAD, RUN, remove(`kt_${i}`), t.reply);
    }
    expect(t.broker.pendingCount).toBe(MAX_PENDING_SHARED_FILES_PER_THREAD);
    expect(t.replies.at(-1)).toMatchObject({ error: { code: "too_many_waiting" } });
  });
});
