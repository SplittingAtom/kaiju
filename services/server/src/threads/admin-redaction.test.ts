import { describe, expect, it } from "vitest";
import type { KaijuEvent } from "@kaiju/protocol";
import {
  KAIJU_ADMIN_RESULT_HIDDEN,
  adminResultGate,
  redactEntry as redactThreadEntry,
  redactEntryPayload as redactPayload,
  redactEvent as redactRunEvent,
  mayHoldStore,
  type AdminResultGate,
} from "./admin-redaction.js";

const member = adminResultGate({ segments: ["kaiju"], teamRole: "member", siteRole: null });
const teamAdmin = adminResultGate({ segments: ["kaiju"], teamRole: "team_admin", siteRole: null });

/** No store on the branch, except where a test says so. */
const NONE: ReadonlySet<string> = new Set();
const redactEntryPayload = (payload: unknown, gate?: AdminResultGate, afterStore = false) =>
  redactPayload(payload, gate, afterStore);
const redactEntry = (
  entry: Parameters<typeof redactThreadEntry>[0],
  gate?: AdminResultGate,
  afterStore = NONE,
) => redactThreadEntry(entry, gate, afterStore);
const redactEvent = (event: KaijuEvent, gate?: AdminResultGate, afterStore = NONE) =>
  redactRunEvent(event, gate, afterStore);

const result = (toolName: string, text = "secret rows") => ({
  type: "message",
  message: {
    role: "toolResult",
    toolCallId: "tc1",
    toolName,
    content: [{ type: "text", text }],
    details: { rows: 3 },
    isError: false,
  },
});

describe("shared-thread redaction of Kaiju admin results (KOBE-623, KA6)", () => {
  it("hides an admin tool's output from a reader without its permission", () => {
    expect(member.hides("mcp__kaiju__team_members_list")).toBe(true);
    expect(member.hides("mcp__kaiju__team_members_set_role")).toBe(true);
  });

  it("shows it to a reader holding the tool's permission", () => {
    expect(teamAdmin.hides("mcp__kaiju__team_members_list")).toBe(false);
  });

  it("never hides the docs tools, other connectors or built-in tools", () => {
    expect(member.hides("mcp__kaiju__docs_index")).toBe(false);
    expect(member.hides("mcp__catalyst__team_members_list")).toBe(false);
    expect(member.hides("bash")).toBe(false);
  });

  it("hides a Kaiju tool the catalog does not know (fail closed)", () => {
    expect(teamAdmin.hides("mcp__kaiju__team_future_tool")).toBe(true);
  });

  it("follows the built-in's fallback name", () => {
    const gate = adminResultGate({
      segments: ["kaiju_builtin"],
      teamRole: "member",
      siteRole: null,
    });
    expect(gate.hides("mcp__kaiju_builtin__team_members_list")).toBe(true);
    // A registered connector that took the name `kaiju` is not the built-in.
    expect(gate.hides("mcp__kaiju__team_members_list")).toBe(false);
  });

  it("replaces content and details, keeping the call's identity", () => {
    const payload = redactEntryPayload(result("mcp__kaiju__team_members_list"), member);
    expect(payload).toEqual({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "tc1",
        toolName: "mcp__kaiju__team_members_list",
        content: [{ type: "text", text: KAIJU_ADMIN_RESULT_HIDDEN }],
        isError: false,
      },
    });
    expect(JSON.stringify(payload)).not.toContain("secret");
  });

  it("leaves the owner's view (no gate) and other entries alone", () => {
    expect(redactEntryPayload(result("mcp__kaiju__team_members_list"), undefined)).toBeUndefined();
    expect(redactEntryPayload(result("bash"), member)).toBeUndefined();
    expect(redactEntryPayload({ type: "message", message: { role: "user" } }, member)).toBe(
      undefined,
    );
  });

  it("marks a served entry and drops its truncation flag", () => {
    const entry = {
      entry_id: "e1",
      payload: result("mcp__kaiju__team_audit_list") as Record<string, unknown>,
      payload_truncated: true as const,
    };
    const out = redactEntry(entry, member) as Record<string, unknown>;
    expect(out.admin_result_hidden).toBe(true);
    expect(out.payload_truncated).toBeUndefined();
    expect(redactEntry(entry, teamAdmin)).toBe(entry);
  });

  it("hides a tool.result event's preview from a reader", () => {
    const event = {
      run_id: "r",
      seq: 4,
      ts: "2026-11-11T00:00:00.000Z",
      type: "tool.result",
      payload: {
        tool_call_id: "tc1",
        tool: "mcp__kaiju__team_members_list",
        is_error: false,
        preview: "secret rows",
        blob_ref: "teams/x/blob",
        truncated: true,
      },
    } as KaijuEvent;
    const out = redactEvent(event, member);
    expect(out.payload).toEqual({
      tool_call_id: "tc1",
      tool: "mcp__kaiju__team_members_list",
      is_error: false,
      preview: KAIJU_ADMIN_RESULT_HIDDEN,
      truncated: false,
    });
    expect(redactEvent(event, teamAdmin)).toBe(event);
    expect(redactEvent(event, undefined)).toBe(event);
  });

  it("redacts the stored entry an entry.committed event carries", () => {
    const event = {
      run_id: "r",
      seq: 5,
      ts: "2026-11-11T00:00:00.000Z",
      type: "entry.committed",
      payload: {
        entry_id: "e1",
        parent_id: null,
        entry_type: "message",
        payload: result("mcp__kaiju__site_users_list"),
      },
    } as unknown as KaijuEvent;
    const out = redactEvent(event, teamAdmin);
    expect(JSON.stringify(out)).not.toContain("secret rows");
    expect(JSON.stringify(out)).toContain(KAIJU_ADMIN_RESULT_HIDDEN);
    const siteAdmin = adminResultGate({
      segments: ["kaiju"],
      teamRole: "member",
      siteRole: "admin",
    });
    expect(redactEvent(event, siteAdmin)).toBe(event);
    const docs = {
      ...event,
      payload: { ...event.payload, payload: result("mcp__kaiju__docs_index") },
    };
    expect(redactEvent(docs as KaijuEvent, member)).toBe(docs);
  });
});

describe("shared-thread redaction of scripts (codemode, KOBE-1076)", () => {
  const ADMIN = "mcp__kaiju__team_members_list";
  const script = (nestedCalls?: unknown) => {
    const entry = result("codemode");
    return { ...entry, message: { ...entry.message, ...(nestedCalls ? { nestedCalls } : {}) } };
  };
  const call = (name: string, over: object = {}) => ({ id: "tc1/1", name, status: "ok", ...over });

  it("hides the result of a script that called a hidden tool, keeping which calls it made", () => {
    const payload = redactEntryPayload(
      script({
        calls: [call("bash"), call(ADMIN, { status: "error", error: "secret rows" })],
        complete: true,
      }),
      member,
    );
    expect(JSON.stringify(payload)).not.toContain("secret");
    expect(payload).toMatchObject({
      message: {
        content: [{ type: "text", text: KAIJU_ADMIN_RESULT_HIDDEN }],
        nestedCalls: { calls: [{ name: "bash" }, { name: ADMIN, status: "error" }] },
      },
    });
  });

  it("shows it to a reader who may see the tool, and a script without such calls to anyone", () => {
    const admin = script({ calls: [call(ADMIN)], complete: true });
    expect(redactEntryPayload(admin, teamAdmin)).toBeUndefined();
    expect(redactEntryPayload(admin, undefined)).toBeUndefined();
    const plain = script({ calls: [call("bash", { argumentsBytes: 9_000 })], complete: false });
    expect(redactEntryPayload(plain, member)).toBeUndefined();
    expect(redactEntryPayload(script(), member)).toBeUndefined();
  });

  it("hides it when the record may have lost names or can't be read (fail closed)", () => {
    const many = Array.from({ length: 256 }, () => call("bash"));
    for (const nested of [
      { calls: many, complete: false },
      { calls: "x" },
      { calls: [{}], complete: true },
      "x",
    ]) {
      expect(JSON.stringify(redactEntryPayload(script(nested), member))).not.toContain("secret");
    }
    expect(redactEntryPayload(script({ calls: many, complete: true }), member)).toBeUndefined();
  });

  it("never serves what scripts stored for later, except to the owner", () => {
    const store = { type: "custom", customType: "codemode-store", data: { set: { k: "secret" } } };
    expect(redactEntryPayload(store, member)).toEqual({
      type: "custom",
      customType: "codemode-store",
    });
    expect(redactEntryPayload(store, undefined)).toBeUndefined();
  });

  it("hides any script's result below a store, and only script results", () => {
    const plain = script({ calls: [call("bash")], complete: true });
    for (const payload of [plain, script()]) {
      expect(JSON.stringify(redactEntryPayload(payload, member, true))).not.toContain("secret");
      expect(redactEntryPayload(payload, undefined, true)).toBeUndefined();
    }
    expect(redactEntryPayload(result("bash"), member, true)).toBeUndefined();

    const below = new Set(["e1"]);
    const entry = (entry_id: string) => ({ entry_id, payload: plain as Record<string, unknown> });
    expect(redactEntry(entry("e1"), member, below)).toMatchObject({ admin_result_hidden: true });
    const other = entry("e2");
    expect(redactEntry(other, member, below)).toBe(other);
    const committed = (id: string) =>
      ({
        type: "entry.committed",
        payload: { entry_id: id, payload: plain },
      }) as unknown as KaijuEvent;
    expect(JSON.stringify(redactEvent(committed("e1"), member, below))).not.toContain("secret");
    const elsewhere = committed("e2");
    expect(redactEvent(elsewhere, member, below)).toBe(elsewhere);
  });

  it("counts an offloaded custom entry as a store: its row can't say (fail closed)", () => {
    const row = (type: string, customType?: string, blobRef: string | null = null) =>
      mayHoldStore({ type, payload: { customType }, blobRef });
    expect(row("custom", "codemode-store")).toBe(true);
    expect(row("custom", undefined, "key")).toBe(true);
    expect(row("custom", "other")).toBe(false);
    expect(row("message", undefined, "key")).toBe(false);
  });

  it("a live script result says nothing itself; its entry follows", () => {
    const event = {
      type: "tool.result",
      payload: {
        tool_call_id: "tc1",
        tool: "codemode",
        ok: true,
        preview: "secret",
        truncated: false,
      },
    } as unknown as KaijuEvent;
    expect(redactEvent(event, member)).toMatchObject({ payload: { preview: "", truncated: true } });
    expect(redactEvent(event, undefined)).toBe(event);
  });
});
