import {
  deleteSharedFilesInputSchema,
  saveSharedFilesInputSchema,
  SHARED_FILE_TOOLS,
  SHARED_FILES_MESSAGE_MAX as MESSAGE_MAX,
  SHARED_FILES_PER_CALL_MAX as PER_CALL_MAX,
} from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { registerSharedFilesHooks } from "./memory-hooks.js";
import {
  SHARED_FILES_MESSAGE_MAX,
  SHARED_FILES_PER_CALL_MAX,
  TOOL_DELETE_SHARED_FILES,
  TOOL_SAVE_SHARED_FILES,
} from "./protocol.js";
import { parseSharedFilesReply, sharedFilesTools } from "./shared-files-tools.js";
import type { ToolsOutcome } from "./client.js";

/** KOBE-1211. */
const SHA = "a".repeat(64);
const input = {
  folder: "/workspace/projects/research",
  message: "Update",
  files: [{ path: "a.md", from: "/workspace/a.md", base_sha256: SHA }],
};

function setup(outcome: ToolsOutcome) {
  const sent: { call: unknown; timeoutMs: number | undefined }[] = [];
  const tools = sharedFilesTools({
    request: (call, options) => {
      sent.push({ call, timeoutMs: options?.timeoutMs });
      return Promise.resolve(outcome);
    },
  });
  const [save, remove] = tools;
  if (!save || !remove) throw new Error("two tools expected");
  return { sent, save, remove };
}

describe("shared file tools (KOBE-1211)", () => {
  it("mirror the protocol's names, limits and fields", () => {
    expect([TOOL_SAVE_SHARED_FILES, TOOL_DELETE_SHARED_FILES]).toEqual([...SHARED_FILE_TOOLS]);
    expect(SHARED_FILES_PER_CALL_MAX).toBe(PER_CALL_MAX);
    expect(SHARED_FILES_MESSAGE_MAX).toBe(MESSAGE_MAX);
    const t = setup({ ok: true, op: "shared_files", outcome: { status: "unchanged" } });
    const fields = (p: unknown) => {
      const props = (p as { properties: Record<string, { items?: { properties: object } }> })
        .properties;
      return [Object.keys(props), Object.keys(props.files?.items?.properties ?? {})];
    };
    expect(fields(t.save.parameters)).toEqual([
      Object.keys(saveSharedFilesInputSchema.shape),
      Object.keys(saveSharedFilesInputSchema.shape.files.element.shape),
    ]);
    expect(fields(t.remove.parameters)).toEqual([
      Object.keys(deleteSharedFilesInputSchema.shape),
      Object.keys(deleteSharedFilesInputSchema.shape.files.element.shape),
    ]);
  });

  it("send the input as it was allowed and wait longer than an approval lives", async () => {
    const t = setup({
      ok: true,
      op: "shared_files",
      outcome: { status: "saved", seq: 4, files: 2 },
    });
    const res = await t.save.execute("c1", input);
    expect(res.content).toEqual([{ type: "text", text: "Saved as version #4 (2 files)." }]);
    expect(t.sent[0]?.call).toEqual({
      op: "shared.files",
      tool_call_id: "c1",
      tool: "save_shared_files",
      input,
    });
    expect(t.sent[0]?.timeoutMs).toBeGreaterThan(60 * 60_000);
  });

  it("fail with the server's reason, and before sending what the wire can't take", async () => {
    const t = setup({ ok: false, error: { code: "changed", message: "Read it again." } });
    await expect(t.remove.execute("c1", input)).rejects.toThrow("changed: Read it again.");
    const long = { path: "a.md", from: `/workspace/${"x".repeat(2000)}` };
    const big = { ...input, files: Array.from({ length: 100 }, () => long) };
    await expect(t.save.execute("c2", big)).rejects.toThrow("name fewer files");
    expect(t.sent).toHaveLength(1);
  });

  it("read only well-formed answers", () => {
    const parse = (outcome: unknown) =>
      parseSharedFilesReply({ id: "1", ok: true, op: "shared_files", outcome });
    expect(parse({ status: "saved", seq: 1, files: 1 })).toBeDefined();
    expect(parse({ status: "unchanged" })).toBeDefined();
    for (const bad of [
      null,
      {},
      { status: "saved" },
      { status: "saved", seq: 0, files: 1 },
      { status: "saved", seq: 1, files: 1, more: 1 },
      { status: "unchanged", seq: 1 },
      { status: "approved" },
    ]) {
      expect(parse(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it("are listed only in runs with a place to save to", () => {
    let active = ["read", TOOL_SAVE_SHARED_FILES, TOOL_DELETE_SHARED_FILES];
    let prompt: () => void = () => {};
    let content: unknown;
    registerSharedFilesHooks(
      {
        on: (_event: string, handler: unknown) => (prompt = handler as () => void),
        getActiveTools: () => active,
        setActiveTools: (names: string[]) => (active = names),
      } as never,
      "/file",
      () => JSON.stringify(content),
    );
    for (const [flag, listed] of [
      [true, true],
      [false, false],
      ["yes", false],
      [undefined, false],
    ] as const) {
      content = { tools: false, text: "", shared_files_write: flag };
      prompt();
      expect(active.includes(TOOL_SAVE_SHARED_FILES), String(flag)).toBe(listed);
      expect(active.includes(TOOL_DELETE_SHARED_FILES), String(flag)).toBe(listed);
      expect(active).toContain("read");
    }
  });
});
