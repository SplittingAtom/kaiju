// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forbidNativeConfirm, renderTeam, stubApi } from "../admin/testing";
import { DraftEditorPage } from "./draft-editor-page";

/**
 * KOBE-961: the Workbench editor follows `skill_draft.changed` (ac-2): a revision made elsewhere
 * (the agent's save, another tab) shows without a reload, and an edit held during an agent turn
 * says so until the turn ends (ac-3).
 */
const BUILDER = {
  role: "contributor",
  permissions: ["team.personal.create", "team.skills.publish"],
} as const;
const skillMd = (body: string) =>
  [
    "---",
    "name: report-writer",
    "description: Writes reports. Use when asked.",
    "---",
    body,
    "",
  ].join("\n");
const DRAFT = (rev: number) => ({
  id: "d-1",
  name: "report-writer",
  shared: false,
  mine: true,
  owner_user_id: "u-me",
  started_from: "blank",
  parent_ref: null,
  from_conversation: false,
  co_edited: false,
  rev,
  size_bytes: 100,
  file_count: 1,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
  updated_by: "u-me",
});
const FILES = [{ path: "SKILL.md", size: 80, kind: "text", updated_at: "x" }];
const bytes = (s: string) => new TextEncoder().encode(s);
const SCAN = (rev: number) => ({
  rev,
  verdict: "pass",
  findings: [],
  scripts: [],
  skipped: [],
  rule_set_version: "4",
});
const DRAFT_ID = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const USER_ID = "1c7f0d4e-5a3c-4d8e-9a43-5f7b0f2d1c12";

class FakeEventSource {
  static last: FakeEventSource | undefined;
  readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  readyState = 1;
  onopen = null;
  onerror = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? [])
      fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const change = (rev: number, extra: Record<string, unknown> = {}) => ({
  draft_id: DRAFT_ID,
  rev,
  revision: {
    rev,
    author: { kind: "agent", user_id: USER_ID, name: "Me", run_id: DRAFT_ID },
    summary: "Saved from the conversation: 1 file changed",
    at: "2026-12-10T10:00:00.000Z",
    restored_from: null,
  },
  agent_turn: false,
  queued_edits: 0,
  gone: false,
  ...extra,
});

beforeEach(() => {
  forbidNativeConfirm();
  FakeEventSource.last = undefined;
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("location", { ...window.location, assign: vi.fn(), reload: vi.fn() });
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.unstubAllGlobals();
});

describe("Workbench editor: live changes (KOBE-961)", () => {
  it("shows a revision made elsewhere without a reload", async () => {
    stubApi({
      "GET /v1/skills/drafts/d-1": [
        [200, { draft: DRAFT(3), files: FILES }],
        [200, { draft: DRAFT(4), files: FILES }],
      ],
      "GET /v1/skills/drafts/d-1/files/SKILL.md": [
        [200, bytes(skillMd("Before."))],
        [200, bytes(skillMd("After the agent."))],
      ],
      "GET /v1/skills/drafts/d-1/scan": [
        [200, SCAN(3)],
        [200, SCAN(4)],
      ],
    } as Parameters<typeof stubApi>[0]);
    renderTeam(<DraftEditorPage draftId="d-1" />, BUILDER);
    await screen.findByDisplayValue("Before.");
    const source = FakeEventSource.last;
    expect(source?.url).toMatch(/^\/v1\/skills\/drafts\/d-1\/changes\?team=/);
    source?.emit("skill_draft.state", change(3));
    source?.emit("skill_draft.changed", change(4));
    expect(await screen.findByDisplayValue("After the agent.")).toBeDefined();
    await screen.findByText("Scanned as saved (revision 4).");
  });

  it("says an edit is held while the agent's turn lasts, and saved once it ends", async () => {
    const calls = stubApi({
      "GET /v1/skills/drafts/d-1": [200, { draft: DRAFT(3), files: FILES }],
      "GET /v1/skills/drafts/d-1/files/SKILL.md": [200, bytes(skillMd("Before."))],
      "GET /v1/skills/drafts/d-1/scan": [200, SCAN(3)],
      "PUT /v1/skills/drafts/d-1/files/SKILL.md": [202, { rev: 3, queued: true, draft: DRAFT(3) }],
    } as Parameters<typeof stubApi>[0]);
    renderTeam(<DraftEditorPage draftId="d-1" />, BUILDER);
    await screen.findByDisplayValue("Before.");
    FakeEventSource.last?.emit("skill_draft.state", change(3, { agent_turn: true }));
    expect(await screen.findByText(/The agent is working on this draft\./)).toBeDefined();
    fireEvent.change(screen.getByLabelText("Instructions (SKILL.md body)"), {
      target: { value: "Mine." },
    });
    expect(
      await screen.findByText(/Saved\. The agent is working on this draft: your changes apply/),
    ).toBeDefined();
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    FakeEventSource.last?.emit("skill_draft.changed", change(3, { agent_turn: false }));
    await waitFor(() => expect(screen.getByText("All changes saved.")).toBeDefined());
  });
});
