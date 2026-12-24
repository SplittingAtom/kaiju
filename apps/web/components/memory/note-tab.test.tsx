// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemoryApi, MemoryDocDetail } from "../../lib/memory/api";
import { IconActionProvider } from "../shell/icon-action";
import { NoteTabContent as Tab } from "./note-tab";

/**
 * KOBE-1053 (MN-1): a note opened from the Files panel's Memory section, read-only in the
 * artifact column: its Markdown rendered without raw HTML, named by its file, with the way to
 * edit it in My memory.
 */
const NoteTabContent = (props: Parameters<typeof Tab>[0]): ReactElement => (
  <IconActionProvider>
    <Tab {...props} />
  </IconActionProvider>
);

const DOC = "0c0ffee0-0000-4000-8000-00000000000a";

const detail = (over: Partial<MemoryDocDetail> = {}): MemoryDocDetail => ({
  id: DOC,
  scope: "user",
  path: "topics/trips/markets.md",
  currentVersion: 3,
  sizeBytes: 40,
  updatedAt: "2026-12-20T10:00:00Z",
  updatedBy: null,
  projectId: null,
  canEdit: true,
  content: "# Christmas markets\n\n- Vienna <script>alert(1)</script>\n",
  versions: [],
  ...over,
});

function fakeApi(...answers: Awaited<ReturnType<MemoryApi["get"]>>[]) {
  const get = vi.fn(() =>
    Promise.resolve(answers.length > 1 ? (answers.shift() as never) : (answers[0] as never)),
  );
  return { get } as unknown as MemoryApi & { get: typeof get };
}

afterEach(cleanup);

describe("NoteTabContent", () => {
  it("renders the note's Markdown, names the tab and links to My memory, axe clean", async () => {
    const api = fakeApi({ ok: true, status: 200, data: detail() });
    const onTitle = vi.fn();
    render(
      <NoteTabContent teamId="t" docId={DOC} titleId="title-1" shown onTitle={onTitle} api={api} />,
    );
    expect(await screen.findByRole("heading", { name: "Christmas markets" })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith(DOC);
    expect(screen.getByRole("heading", { level: 2, name: "markets.md" }).id).toBe("title-1");
    expect(screen.getByText("My notes · topics/trips/markets.md · version 3")).toBeTruthy();
    expect(document.querySelector("script")).toBeNull();
    expect(onTitle).toHaveBeenCalledWith("markets.md");
    const link = screen.getByRole("link", { name: "Edit in My memory" });
    expect(link.getAttribute("href")).toBe("/me/memory?tab=notes");
    const found = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it("says when the note is gone or memory is off", async () => {
    const api = fakeApi({
      ok: false,
      error: { status: 404, code: "memory_not_found", message: "No such memory file." },
    });
    render(<NoteTabContent teamId="t" docId={DOC} titleId="x" shown onTitle={vi.fn()} api={api} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This memory file no longer exists.",
    );
    cleanup();
    const off = fakeApi({
      ok: false,
      error: { status: 403, code: "memory_disabled", message: "off" },
    });
    render(<NoteTabContent teamId="t" docId={DOC} titleId="x" shown onTitle={vi.fn()} api={off} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Memory is turned off for this workspace.",
    );
  });

  it("reads the note again when its tab comes back on screen", async () => {
    const api = fakeApi(
      { ok: true, status: 200, data: detail() },
      {
        ok: true,
        status: 200,
        data: detail({ content: "Updated by the agent", currentVersion: 4 }),
      },
    );
    const props = { teamId: "t", docId: DOC, titleId: "x", onTitle: vi.fn(), api };
    const { rerender } = render(<NoteTabContent {...props} shown />);
    await screen.findByRole("heading", { name: "Christmas markets" });
    rerender(<NoteTabContent {...props} shown={false} />);
    rerender(<NoteTabContent {...props} shown />);
    expect(await screen.findByText("Updated by the agent")).toBeTruthy();
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("names a project note's group", async () => {
    const api = fakeApi({
      ok: true,
      status: 200,
      data: detail({ scope: "project", path: "a.md" }),
    });
    render(<NoteTabContent teamId="t" docId={DOC} titleId="x" shown onTitle={vi.fn()} api={api} />);
    expect(await screen.findByText("Project notes · a.md · version 3")).toBeTruthy();
  });
});
