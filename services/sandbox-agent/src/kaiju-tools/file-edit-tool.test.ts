import { describe, expect, it } from "vitest";
import {
  CAPABILITY_FILE_EDITS,
  FILE_EDIT_CONTENT_MAX_BYTES,
  FILE_EDIT_EDITS_MAX,
  FILE_EDIT_SUMMARY_MAX,
  PROPOSE_FILE_EDIT_TOOL,
  kaijuToolsResponseSchema,
  proposeFileEditInputSchema,
} from "@kaiju/protocol";
import type { ToolsOutcome } from "./client.js";
import { fileEditsEnabled, registerKaijuTools } from "./extension.js";
import { parseFileEditReply, proposeFileEditTool } from "./file-edit-tool.js";
import * as P from "./protocol.js";
import type { ToolsTransport } from "./tools.js";

const SHA = "c".repeat(64);
const PROPOSED = {
  ok: true,
  op: "file_edit_propose",
  status: "awaiting_user",
  path: "notes.md",
  base_sha256: SHA,
} as const satisfies ToolsOutcome;

function transport(outcome: ToolsOutcome) {
  const calls: unknown[] = [];
  const t: ToolsTransport = {
    request: (call) => {
      calls.push(call);
      return Promise.resolve(outcome);
    },
  };
  return { t, calls };
}

const input = { path: "/workspace/notes.md", content: "# Notes\n", summary: "Tidy the notes" };

describe("propose_file_edit (KOBE-462)", () => {
  it("mirrors the protocol and sends file.edit_propose", async () => {
    expect(P.OP_FILE_EDIT_PROPOSE).toBe("file.edit_propose");
    expect(P.OPS).toContain("file.edit_propose");
    expect(P.TOOL_PROPOSE_FILE_EDIT).toBe(PROPOSE_FILE_EDIT_TOOL);
    expect(P.FILE_EDIT_CONTENT_MAX_BYTES).toBe(FILE_EDIT_CONTENT_MAX_BYTES);
    expect(P.FILE_EDIT_SUMMARY_MAX).toBe(FILE_EDIT_SUMMARY_MAX);
    expect(CAPABILITY_FILE_EDITS).toBe("file_edits");
    expect(proposeFileEditInputSchema.safeParse(input).success).toBe(true);
    const { t, calls } = transport(PROPOSED);
    const result = await proposeFileEditTool(t).execute("call_9", input);
    expect(calls).toEqual([
      { op: "file.edit_propose", tool_call_id: "call_9", tool: "propose_file_edit", input },
    ]);
    const text = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
    expect(text).toMatchObject({ status: "awaiting_user", path: "notes.md", base_sha256: SHA });
    expect(text.next).toContain("Nothing was written");
  });

  it("tells the model to propose rather than edit the viewed file", () => {
    const tool = proposeFileEditTool(transport(PROPOSED).t);
    expect(tool.promptGuidelines?.join(" ")).toMatch(/instead of changing that file/);
  });

  it("refuses bad input before sending anything", async () => {
    const { t, calls } = transport(PROPOSED);
    const tool = proposeFileEditTool(t);
    for (const bad of [
      { ...input, summary: "" },
      { ...input, path: "../etc/passwd" },
      { ...input, content: "a\u0000b" },
      { ...input, content: "x".repeat(FILE_EDIT_CONTENT_MAX_BYTES + 1) },
      { ...input, extra: true },
      { path: "a.md", content: "x" },
    ]) {
      await expect(tool.execute("call_1", bad)).rejects.toThrow(/invalid input/);
    }
    expect(calls).toEqual([]);
  });

  it("takes an edit list instead of the content (KOBE-879, HI11)", async () => {
    expect(P.FILE_EDIT_EDITS_MAX).toBe(FILE_EDIT_EDITS_MAX);
    const edited = {
      path: "/workspace/page.html",
      edits: [{ old: "<h1>Old</h1>", new: "<h1>New</h1>" }],
      summary: "Renames the page",
    };
    expect(proposeFileEditInputSchema.safeParse(edited).success).toBe(true);
    const { t, calls } = transport(PROPOSED);
    const tool = proposeFileEditTool(t);
    await tool.execute("call_e", edited);
    expect(calls).toEqual([
      { op: "file.edit_propose", tool_call_id: "call_e", tool: "propose_file_edit", input: edited },
    ]);
    const params = tool.parameters as { required: string[]; properties: Record<string, unknown> };
    expect(params.required).toEqual(["path", "summary"]);
    expect(params.properties).toHaveProperty("edits");
    expect(tool.description).toMatch(/edits/);
    expect(tool.promptGuidelines?.join(" ")).toMatch(/small change.*send edits/i);
  });

  it("refuses a bad edit list before sending anything", async () => {
    const { t, calls } = transport(PROPOSED);
    const tool = proposeFileEditTool(t);
    const { path, summary } = { path: "a.md", summary: "s" };
    const many = Array.from({ length: FILE_EDIT_EDITS_MAX + 1 }, (_, i) => ({
      old: `o${i}`,
      new: "n",
    }));
    for (const bad of [
      { path, summary },
      { path, summary, content: "x", edits: [{ old: "a", new: "b" }] },
      { path, summary, edits: [] },
      { path, summary, edits: [{ old: "", new: "b" }] },
      { path, summary, edits: [{ old: "a" }] },
      { path, summary, edits: [{ old: "a", new: "b", extra: 1 }] },
      { path, summary, edits: [{ old: "a", new: "b\u0000" }] },
      { path, summary, edits: "a->b" },
      { path, summary, edits: many },
      {
        path,
        summary,
        edits: [{ old: "a", new: "x".repeat(FILE_EDIT_CONTENT_MAX_BYTES) }],
      },
    ]) {
      expect(proposeFileEditInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
      await expect(tool.execute("call_1", bad)).rejects.toThrow(/invalid input/);
    }
    expect(calls).toEqual([]);
  });

  it("sends 512 KiB of content or edits; 1 byte more is refused as before (KOBE-943)", async () => {
    expect(P.FILE_EDIT_CONTENT_MAX_BYTES).toBe(512 * 1024);
    const { t, calls } = transport(PROPOSED);
    const tool = proposeFileEditTool(t);
    const whole = { ...input, content: "x".repeat(FILE_EDIT_CONTENT_MAX_BYTES) };
    const half = "y".repeat(FILE_EDIT_CONTENT_MAX_BYTES / 2);
    const edited = { path: "a.md", summary: "s", edits: [{ old: half, new: half }] };
    await tool.execute("call_w", whole);
    await tool.execute("call_e", edited);
    expect(calls).toEqual([
      { op: "file.edit_propose", tool_call_id: "call_w", tool: "propose_file_edit", input: whole },
      { op: "file.edit_propose", tool_call_id: "call_e", tool: "propose_file_edit", input: edited },
    ]);
    for (const bad of [
      { ...whole, content: `${whole.content}x` },
      { ...edited, edits: [{ old: half, new: `${half}y` }] },
    ]) {
      await expect(tool.execute("call_1", bad)).rejects.toThrow(/^invalid input: expected/);
    }
    expect(calls).toHaveLength(2);
  });

  it("refuses content that would not fit one wire frame as JSON, before sending", async () => {
    const { t, calls } = transport(PROPOSED);
    const newlines = { ...input, content: "\n".repeat(FILE_EDIT_CONTENT_MAX_BYTES) };
    await expect(proposeFileEditTool(t).execute("call_1", newlines)).rejects.toThrow(
      /too large to send \(policy.check frame \d+ bytes, limit 1048576\)/,
    );
    expect(calls).toEqual([]);
  });

  it("fails the tool with the server's refusal", async () => {
    const tool = proposeFileEditTool(
      transport({ ok: false, error: { code: "read_only", message: "Project files." } }).t,
    );
    await expect(tool.execute("call_1", input)).rejects.toThrow("read_only: Project files.");
  });

  it("parses only well-formed answers (fail closed)", () => {
    const reply = { id: "kt_1", ...PROPOSED };
    expect(parseFileEditReply(reply)).toEqual(reply);
    expect(kaijuToolsResponseSchema.safeParse(reply).success).toBe(true);
    expect(parseFileEditReply({ ...reply, status: "applied" })).toBeUndefined();
    expect(parseFileEditReply({ ...reply, base_sha256: "x" })).toBeUndefined();
  });

  it("works for the member's own files and the conversation's project, new files too (KOBE-591)", async () => {
    const tool = proposeFileEditTool(transport(PROPOSED).t);
    expect(tool.description).toMatch(/the user's own files/);
    expect(tool.description).toMatch(/conversation's project/);
    expect(tool.description).toMatch(/new file/);
    expect(tool.description).toMatch(/accepting saves it there/);
    // A new file has no base: the answer omits base_sha256 and still parses.
    const created = {
      ok: true,
      op: "file_edit_propose",
      status: "awaiting_user",
      path: "projects/p/new.md",
    } as const;
    const reply = { id: "kt_2", ...created };
    expect(parseFileEditReply(reply)).toEqual(reply);
    expect(kaijuToolsResponseSchema.safeParse(reply).success).toBe(true);
    const result = await proposeFileEditTool(transport(created).t).execute("call_2", {
      ...input,
      path: "/workspace/projects/p/new.md",
    });
    const text = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
    expect(text).toMatchObject({ status: "awaiting_user", path: "projects/p/new.md" });
    expect(text).not.toHaveProperty("base_sha256");
  });

  it("is registered only with the file_edits flag, read once", () => {
    const env: Record<string, string | undefined> = { KAIJU_TOOLS_FILE_EDITS: "1" };
    expect(fileEditsEnabled(env)).toBe(true);
    expect(env.KAIJU_TOOLS_FILE_EDITS).toBeUndefined();
    const names = (fileEdits: boolean) => {
      const registered: string[] = [];
      registerKaijuTools(
        { registerTool: (tool) => registered.push((tool as { name: string }).name) },
        transport(PROPOSED).t,
        { fileEdits },
      );
      return registered;
    };
    expect(names(true)).toContain("propose_file_edit");
    expect(names(false)).not.toContain("propose_file_edit");
  });
});
