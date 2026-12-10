// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamAccess } from "../../../lib/admin/nav/types";
import { forbidNativeConfirm, ME, stubApi, TEAM } from "../../admin/testing";
import { SkillBuilderTab } from "./skill-builder-tab";

/**
 * KOBE-963 (skill builder §6.3): the builder beside the chat. ac-1 its five sections with the
 * Workbench's rights; ac-2 the agent's edits as a diff with Undo, live from the change stream;
 * held edits and History; ac-3 axe.
 */
const BUILDER = ["team.personal.create", "team.skills.publish"];
const access = (permissions: readonly string[]): TeamAccess => ({
  console: "team",
  user: ME,
  team: TEAM,
  role: "contributor",
  permissions,
});
const skillMd = (body: string) =>
  [
    "---",
    "name: report-writer",
    "description: Writes reports. Use when asked.",
    "---",
    body,
    "",
  ].join("\n");
const DRAFT = (rev: number, over: Record<string, unknown> = {}) => ({
  id: "d-1",
  name: "report-writer",
  shared: false,
  mine: true,
  owner_user_id: ME.id,
  started_from: "thread",
  parent_ref: null,
  from_conversation: true,
  co_edited: false,
  rev,
  size_bytes: 100,
  file_count: 1,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-10T10:00:00Z",
  updated_by: ME.id,
  ...over,
});
const FILES = [{ path: "SKILL.md", size: 80, kind: "text", updated_at: "x" }];
const bytes = (s: string) => new TextEncoder().encode(s);
const SCAN = (rev: number) => ({ rev, verdict: "pass", findings: [], scripts: [], skipped: [] });
const RUN = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const DRAFT_UUID = "5d1c2b3a-4f5e-4d6c-8b7a-9f8e7d6c5b4a";
const ME_UUID = "1c7f0d4e-5a3c-4d8e-9a43-5f7b0f2d1c12";

const REVISIONS = {
  draft: DRAFT(4),
  agent_turn: false,
  revisions: [
    {
      rev: 4,
      author: { kind: "agent", user_id: ME.id, name: "Ada" },
      run_id: RUN,
      summary: "Asked for a table",
      at: "2026-12-10T10:00:00Z",
      restored_from: null,
      squashed: 0,
      files: [{ path: "SKILL.md", sha256: "b".repeat(64) }],
    },
    {
      rev: 3,
      author: { kind: "member", user_id: ME.id, name: "Ada" },
      run_id: null,
      summary: "Edited SKILL.md",
      at: "2026-12-10T09:00:00Z",
      restored_from: null,
      squashed: 0,
      files: [{ path: "SKILL.md", sha256: "a".repeat(64) }],
    },
  ],
  queued: [],
};

class FakeEventSource {
  static last: FakeEventSource | undefined;
  readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  readyState = 1;
  onopen = null;
  onerror = null;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {}
  emit(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? [])
      fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

/** A `skill_draft.changed` message whose newest revision is the agent's (or `kind`'s). */
const change = (rev: number, extra: Record<string, unknown> = {}, kind = "agent") => ({
  draft_id: DRAFT_UUID,
  rev,
  revision: {
    rev,
    author: { kind, user_id: ME_UUID, name: "Ada", run_id: kind === "agent" ? RUN : null },
    summary: "Asked for a table",
    at: "2026-12-10T10:00:00.000Z",
    restored_from: null,
  },
  agent_turn: false,
  queued_edits: 0,
  gone: false,
  ...extra,
});

function routes(over: Record<string, unknown> = {}) {
  return stubApi({
    "GET /v1/skills/drafts/d-1": [200, { draft: DRAFT(4), files: FILES }],
    "GET /v1/skills/drafts/d-1/files/SKILL.md": [
      200,
      bytes(skillMd("Be brief. End with a table.")),
    ],
    "GET /v1/skills/drafts/d-1/scan": [200, SCAN(4)],
    "GET /v1/skills/drafts/d-1/revisions": [200, REVISIONS],
    "GET /v1/skills/drafts/d-1/revisions/4/files/SKILL.md": [
      200,
      bytes(skillMd("Be brief. End with a table.")),
    ],
    "GET /v1/skills/drafts/d-1/revisions/3/files/SKILL.md": [200, bytes(skillMd("Be brief."))],
    ...over,
  } as Parameters<typeof stubApi>[0]);
}

function open(permissions: readonly string[] = BUILDER) {
  const onClose = vi.fn();
  const onTitle = vi.fn();
  const view = render(
    <SkillBuilderTab
      teamId={TEAM.id}
      draftId="d-1"
      titleId="builder-title"
      onTitle={onTitle}
      onClose={onClose}
      loadAccess={async () => ({ ok: true, status: 200, data: access(permissions) })}
    />,
  );
  return { ...view, onClose, onTitle };
}

beforeEach(() => {
  forbidNativeConfirm();
  FakeEventSource.last = undefined;
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.unstubAllGlobals();
});

describe("Skill builder beside the chat: sections and rights (ac-1)", () => {
  it("has Overview, Files, Test, Evals and History, and names its tab by the draft", async () => {
    routes();
    const { onTitle } = open();
    expect(await screen.findByRole("heading", { name: "report-writer" })).toBeDefined();
    expect(onTitle).toHaveBeenCalledWith("report-writer");
    const tabs = within(screen.getByRole("tablist", { name: "Skill builder" }));
    expect(tabs.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Overview",
      "Files",
      "Test",
      "Evals",
      "History",
    ]);
    expect(screen.getByText("Writes reports. Use when asked.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Save version" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(screen.getByRole("switch", { name: /Share with team builders/ })).toBeDefined();
    expect(screen.getByRole("button", { name: "Delete draft" })).toBeDefined();
    await userEvent.click(tabs.getByRole("tab", { name: "Files" }));
    expect(await screen.findByLabelText("Instructions (SKILL.md body)")).toBeDefined();
  });

  it("keeps today's rights: no Save version without them, no sharing of another's draft", async () => {
    routes({
      "GET /v1/skills/drafts/d-1": [
        200,
        { draft: DRAFT(4, { mine: false, shared: true, owner_user_id: "u-x" }), files: FILES },
      ],
    });
    open([]);
    await screen.findByRole("heading", { name: "report-writer" });
    expect(screen.getByRole("button", { name: "Save version" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.queryByRole("switch", { name: /Share with team builders/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete draft" })).toBeNull();
    expect(screen.getByText(/A draft shared with you/)).toBeDefined();
  });

  it("says when the draft is gone and offers to close the tab", async () => {
    stubApi({});
    const { onClose } = open();
    expect(
      await screen.findByText("This draft was deleted, or is no longer shared with you."),
    ).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Close this tab" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("Skill builder: the agent's edits, live, with a diff and Undo (ac-2)", () => {
  it("shows the agent's newest change as a red/green diff, and Undo puts the one before back", async () => {
    const calls = routes({
      "POST /v1/skills/drafts/d-1/undo": [200, { rev: 5, restored_from: 3, draft: DRAFT(5) }],
    });
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    FakeEventSource.last?.emit("skill_draft.state", change(4));
    expect(
      await screen.findAllByText(
        /Kaiju \(Ada.s agent\) changed this draft at .*: Asked for a table/,
      ),
    ).toBeDefined();
    // A live region that stays mounted announces it (review L5).
    expect(document.querySelector('p[aria-live="polite"].sr-only')?.textContent).toMatch(
      /changed this draft at .*: Asked for a table/,
    );
    await userEvent.click(screen.getByRole("button", { name: "Show changes" }));
    const diff = await screen.findByRole("region", { name: "Changes to SKILL.md" });
    const removed = diff.querySelector('[data-diff="removed"]');
    const added = diff.querySelector('[data-diff="added"]');
    expect(removed?.textContent).toBe("- Be brief.");
    expect(added?.textContent).toBe("+ Be brief. End with a table.");
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/undo"))).toBe(true));
    const undo = calls.find((c) => c.url.endsWith("/undo"));
    expect(undo?.headers.get("if-match")).toBe('"4"');
    // The files are read again after it.
    await waitFor(() =>
      expect(calls.filter((c) => c.url === "/v1/skills/drafts/d-1").length).toBeGreaterThan(1),
    );
    // The stream then reports the member's restore: the agent's notice goes.
    FakeEventSource.last?.emit("skill_draft.changed", change(5, {}, "member"));
    await waitFor(() => expect(screen.queryAllByText(/changed this draft at/)).toEqual([]));
  });

  it("Undo after the member typed undoes the agent's change, never the member's edit (review H1)", async () => {
    const calls = routes({
      "PUT /v1/skills/drafts/d-1/files/SKILL.md": [200, { rev: 5, queued: false, draft: DRAFT(5) }],
      "POST /v1/skills/drafts/d-1/undo": [
        409,
        { code: "stale_revision", message: "Ada changed this draft." },
      ],
    });
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    FakeEventSource.last?.emit("skill_draft.state", change(4));
    await screen.findAllByText(/changed this draft at/);
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    fireEvent.change(await screen.findByLabelText("Instructions (SKILL.md body)"), {
      target: { value: "Mine." },
    });
    // While the edit is unsaved, Undo waits.
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
    await screen.findByText("All changes saved.");
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/undo"))).toBe(true));
    // It names the revision the notice showed, so the server refuses rather than undo rev 5.
    expect(calls.find((c) => c.url.endsWith("/undo"))?.headers.get("if-match")).toBe('"4"');
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The draft changed since this change");
    // Autosave goes on: no conflict.
    expect(screen.queryByText(/Not saved: someone else changed this draft/)).toBeNull();
  });

  it("keeps autosaving when the agent changes another file while the member types (review M4)", async () => {
    const calls = routes({
      "GET /v1/skills/drafts/d-1": [
        [200, { draft: DRAFT(4), files: FILES }],
        [
          200,
          {
            draft: DRAFT(5),
            files: [...FILES, { path: "references/x.md", size: 3, kind: "text", updated_at: "x" }],
          },
        ],
      ],
      "GET /v1/skills/drafts/d-1/revisions": [
        200,
        {
          ...REVISIONS,
          draft: DRAFT(5),
          revisions: [
            {
              ...REVISIONS.revisions[0],
              rev: 5,
              files: [
                { path: "SKILL.md", sha256: "b".repeat(64) },
                { path: "references/x.md", sha256: "c".repeat(64) },
              ],
            },
            ...REVISIONS.revisions,
          ],
        },
      ],
      "PUT /v1/skills/drafts/d-1/files/SKILL.md": [200, { rev: 6, queued: false, draft: DRAFT(6) }],
    });
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    FakeEventSource.last?.emit("skill_draft.state", change(4));
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    fireEvent.change(await screen.findByLabelText("Instructions (SKILL.md body)"), {
      target: { value: "Mine." },
    });
    FakeEventSource.last?.emit("skill_draft.changed", change(5));
    await screen.findByText("All changes saved.");
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.headers.get("if-match")).toBe('"5"');
    expect(screen.getByDisplayValue("Mine.")).toBeDefined();
    expect(screen.queryByText(/Not saved: someone else changed this draft/)).toBeNull();
  });

  it("waits with Undo while the agent's turn holds the draft, and says edits are held", async () => {
    routes();
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    FakeEventSource.last?.emit("skill_draft.state", change(4, { agent_turn: true }));
    await screen.findAllByText(/Kaiju \(Ada.s agent\) changed this draft/);
    expect(screen.getByRole("button", { name: "Undo" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Undo is available when the agent's turn ends.")).toBeDefined();
    expect(
      screen.getByText(/The agent is working on this draft\. Your edits are saved/),
    ).toBeDefined();
  });

  it("tells the member when their held edit replaced a co-editor's", async () => {
    routes({
      "PUT /v1/skills/drafts/d-1/files/SKILL.md": [
        202,
        {
          rev: 4,
          queued: true,
          replaced_held: { author_user_id: "u-other", queued_at: "2026-12-10T10:05:00Z" },
          draft: DRAFT(4),
        },
      ],
    });
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    FakeEventSource.last?.emit("skill_draft.state", change(4, { agent_turn: true }));
    await userEvent.click(screen.getByRole("tab", { name: "Files" }));
    fireEvent.change(await screen.findByLabelText("Instructions (SKILL.md body)"), {
      target: { value: "Mine." },
    });
    expect(
      await screen.findByText(/Your held edit of SKILL\.md replaced a co-editor's held edit/),
    ).toBeDefined();
    expect(
      screen.getByText(/Saved\. The agent is working on this draft: your changes apply/),
    ).toBeDefined();
  });
});

describe("Skill builder: History", () => {
  it("lists revisions with who, when and what, and Restore asks before putting one back", async () => {
    const calls = routes({
      "POST /v1/skills/drafts/d-1/revisions/3/restore": [
        200,
        { rev: 5, restored_from: 3, draft: DRAFT(5) },
      ],
    });
    open();
    await screen.findByRole("heading", { name: "report-writer" });
    await userEvent.click(screen.getByRole("tab", { name: "History" }));
    const list = await screen.findByRole("list", { name: "Revisions, newest first" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((i) => i.querySelector("p")?.textContent)).toEqual([
      "Asked for a table",
      "Edited SKILL.md",
    ]);
    expect(items[0]?.textContent).toContain("Revision 4 · Kaiju (your agent)");
    expect(items[1]?.textContent).toContain("Revision 3 · You");
    await userEvent.click(screen.getByRole("button", { name: "Restore revision 3" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/revisions/3/restore"))).toBe(
        true,
      ),
    );
  });
});

describe("Skill builder: accessibility (ac-3)", () => {
  it("has no axe violations (WCAG 2.1 A and AA) with the agent's change open", async () => {
    routes();
    const { container } = open();
    await screen.findByRole("heading", { name: "report-writer" });
    FakeEventSource.last?.emit("skill_draft.state", change(4));
    await userEvent.click(await screen.findByRole("button", { name: "Show changes" }));
    await screen.findByRole("region", { name: "Changes to SKILL.md" });
    const found = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
