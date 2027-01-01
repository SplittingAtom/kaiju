import { describe, expect, it } from "vitest";
import {
  ALWAYS_ASK_TOOLS,
  BUILTIN_TOOLS,
  deleteSharedFilesInputSchema,
  kaijuToolsRequestSchema,
  saveSharedFilesInputSchema,
  SHARED_FILES_PER_CALL_MAX,
  SHARED_FILE_TOOLS,
} from "./index.js";
import { decodeSandboxFrame, serverToSandboxFrameSchema } from "./sandbox-wire/index.js";

/** KOBE-1211: the contract of `save_shared_files` and `delete_shared_files`. */
const SHA = "a".repeat(64);
const ID = "11111111-1111-4111-8111-111111111111";
const save = {
  folder: "/workspace/projects/research",
  message: "Update the plan",
  files: [{ path: "plan.md", from: "/workspace/drafts/plan.md", base_sha256: SHA }],
};
const del = {
  folder: "/workspace/projects/research",
  message: "Tidy",
  files: [
    { path: "old.md", base_sha256: SHA },
    { path: "a.md", base_sha256: SHA, move_to: "b/a.md" },
  ],
};

describe("shared file tools (KOBE-1211)", () => {
  it("are built-ins that always ask; deleting is destructive", () => {
    expect(BUILTIN_TOOLS.save_shared_files).toMatchObject({ source: "kaiju", risk: "write" });
    expect(BUILTIN_TOOLS.delete_shared_files).toMatchObject({ risk: "destructive" });
    expect([...ALWAYS_ASK_TOOLS].sort()).toEqual([...SHARED_FILE_TOOLS].sort());
  });

  it("take one spelling of the folder, a one-line message and bounded files", () => {
    expect(saveSharedFilesInputSchema.safeParse(save).success).toBe(true);
    expect(deleteSharedFilesInputSchema.safeParse(del).success).toBe(true);
    const bad: unknown[] = [
      { ...save, folder: "research" },
      { ...save, folder: "/workspace/projects/research/" },
      { ...save, folder: "/workspace/projects/../research" },
      { ...save, message: " " },
      { ...save, message: "one\ntwo" },
      { ...save, files: [] },
      { ...save, files: [{ path: "/plan.md", from: "x" }] },
      { ...save, files: [{ path: "../plan.md", from: "x" }] },
      { ...save, files: [{ path: "plan.md", from: "x", base_sha256: "A" }] },
      {
        ...save,
        files: Array.from({ length: SHARED_FILES_PER_CALL_MAX + 1 }, (_, i) => ({
          path: `${i}.md`,
          from: "x",
        })),
      },
      { ...save, project_id: ID },
    ];
    for (const input of bad) {
      expect(saveSharedFilesInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(
        false,
      );
    }
    // A delete always names the version it deletes.
    expect(
      deleteSharedFilesInputSchema.safeParse({ ...del, files: [{ path: "old.md" }] }).success,
    ).toBe(false);
  });

  it("never changes the input, so the hash of the allowed call still fits", () => {
    const input = { ...save, message: " padded " };
    expect(saveSharedFilesInputSchema.parse(input)).toEqual(input);
  });

  it("carries each tool only with its own input", () => {
    const frame = (tool: string, input: unknown) =>
      decodeSandboxFrame(
        JSON.stringify({
          v: 1,
          type: "shared_files.change",
          request_id: "r1",
          run_id: ID,
          thread_id: ID,
          tool_call_id: "c1",
          tool,
          input,
        }),
      ).ok;
    expect(frame("save_shared_files", save)).toBe(true);
    expect(frame("delete_shared_files", del)).toBe(true);
    expect(frame("delete_shared_files", save)).toBe(false);
    expect(frame("save_shared_files", del)).toBe(false);
    expect(
      kaijuToolsRequestSchema.safeParse({
        id: "k1",
        op: "shared.files",
        tool_call_id: "c1",
        tool: "save_shared_files",
        input: save,
      }).success,
    ).toBe(true);
    const result = { v: 1, type: "shared_files.result", request_id: "r1" };
    expect(
      serverToSandboxFrameSchema.safeParse({
        ...result,
        ok: true,
        op: "shared_files",
        outcome: { status: "saved", seq: 2, files: 1 },
      }).success,
    ).toBe(true);
    expect(
      serverToSandboxFrameSchema.safeParse({
        ...result,
        ok: false,
        error: { code: "changed", message: "x" },
      }).success,
    ).toBe(true);
  });
});
