// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemoryApi, MemoryDocSummary, MemoryTarget } from "../../lib/memory/api";
import type { ReactElement } from "react";
import { IconActionProvider } from "../shell/icon-action";
import { NotesSection as Section } from "./notes-section";

// The rows' ⋯ menus (KOBE-1056) are icon actions with tooltips, as in the app.
const NotesSection = (props: Parameters<typeof Section>[0]): ReactElement => (
  <IconActionProvider>
    <Section {...props} />
  </IconActionProvider>
);

/**
 * KOBE-1053 (MN-1, MN-2): the Files panel's Memory section lists My notes and the notes of the
 * conversation's project, with folders from the note paths, read through `/v1/memory`; a note
 * opens as a tab; a scope whose switch is off is not shown, and with both off nor is the section.
 */
const TEAM = "00000000-0000-4000-8000-0000000000t1";
const PROJECT = "00000000-0000-4000-8000-0000000000p1";

const doc = (id: string, path: string, scope: "user" | "project" = "user"): MemoryDocSummary => ({
  id,
  scope,
  path,
  currentVersion: 1,
  sizeBytes: 10,
  updatedAt: "2026-12-20T10:00:00Z",
  updatedBy: null,
});

const DISABLED = {
  ok: false as const,
  error: { status: 403, code: "memory_disabled", message: "Memory is turned off for this scope." },
};

type Answer = Awaited<ReturnType<MemoryApi["list"]>>;
const listed = (docs: readonly MemoryDocSummary[]): Answer => ({
  ok: true,
  status: 200,
  data: { docs },
});

function fakeApi(answers: { user: Answer; project?: Answer }) {
  const list = vi.fn((target: MemoryTarget) =>
    Promise.resolve(target.scope === "user" ? answers.user : (answers.project ?? listed([]))),
  );
  return { list } as unknown as MemoryApi & { list: typeof list };
}

afterEach(cleanup);

describe("NotesSection", () => {
  it("lists My notes with folders from the paths and opens a note, axe clean", async () => {
    const api = fakeApi({
      user: listed([doc("d1", "MEMORY.md"), doc("d2", "topics/trips/2026-12-markets.md")]),
    });
    const onOpen = vi.fn();
    render(<NotesSection teamId={TEAM} api={api} activeProjectId={null} onOpenNote={onOpen} />);
    const mine = await screen.findByRole("group", { name: "My notes" });
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Memory" })).toBeTruthy();
    const topics = within(mine).getByRole("button", { name: "topics" });
    expect(topics.getAttribute("aria-expanded")).toBe("false");
    expect(within(mine).queryByRole("button", { name: /2026-12-markets/ })).toBeNull();
    await userEvent.click(topics);
    await userEvent.click(within(mine).getByRole("button", { name: "trips" }));
    await userEvent.click(
      within(mine).getByRole("button", { name: "Open note 2026-12-markets.md" }),
    );
    expect(onOpen).toHaveBeenCalledWith("d2");
    await userEvent.click(within(mine).getByRole("button", { name: "Open note MEMORY.md" }));
    expect(onOpen).toHaveBeenLastCalledWith("d1");
    const found = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it("adds the conversation's project notes, named by the project", async () => {
    const api = fakeApi({
      user: listed([]),
      project: listed([doc("p1", "decisions.md", "project")]),
    });
    const onOpen = vi.fn();
    render(
      <NotesSection
        teamId={TEAM}
        api={api}
        activeProjectId={PROJECT}
        projectName="Travel plans"
        onOpenNote={onOpen}
      />,
    );
    const project = await screen.findByRole("group", { name: "Project notes (Travel plans)" });
    expect(api.list).toHaveBeenCalledWith({ scope: "project", projectId: PROJECT });
    await userEvent.click(within(project).getByRole("button", { name: "Open note decisions.md" }));
    expect(onOpen).toHaveBeenCalledWith("p1");
    const mine = screen.getByRole("group", { name: "My notes" });
    expect(within(mine).getByText("No notes yet.")).toBeTruthy();
  });

  it("hides a scope whose switch is off", async () => {
    const api = fakeApi({ user: DISABLED, project: listed([doc("p1", "a.md", "project")]) });
    render(<NotesSection teamId={TEAM} api={api} activeProjectId={PROJECT} onOpenNote={vi.fn()} />);
    await screen.findByRole("group", { name: "Project notes" });
    expect(screen.queryByRole("group", { name: "My notes" })).toBeNull();
  });

  it("shows nothing when memory is off for both", async () => {
    const api = fakeApi({ user: DISABLED, project: DISABLED });
    const { container } = render(
      <NotesSection teamId={TEAM} api={api} activeProjectId={PROJECT} onOpenNote={vi.fn()} />,
    );
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });

  it("says so when notes can't be read, and reads again on Try again", async () => {
    const api = fakeApi({
      user: { ok: false, error: { status: 500, code: "internal", message: "boom" } },
    });
    render(<NotesSection teamId={TEAM} api={api} activeProjectId={null} onOpenNote={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Your notes could not be read.");
    await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("reads again when the Files panel refreshes", async () => {
    const api = fakeApi({ user: listed([doc("d1", "MEMORY.md")]) });
    const { rerender } = render(
      <NotesSection teamId={TEAM} api={api} activeProjectId={null} onOpenNote={vi.fn()} />,
    );
    await screen.findByRole("group", { name: "My notes" });
    rerender(
      <NotesSection
        teamId={TEAM}
        api={api}
        activeProjectId={null}
        refreshKey={1}
        onOpenNote={vi.fn()}
      />,
    );
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  it("marks the note open in the artifact column", async () => {
    const api = fakeApi({ user: listed([doc("d1", "MEMORY.md")]) });
    render(
      <NotesSection
        teamId={TEAM}
        api={api}
        activeProjectId={null}
        openId="d1"
        onOpenNote={vi.fn()}
      />,
    );
    const row = await screen.findByRole("button", { name: "Open note MEMORY.md" });
    expect(row.getAttribute("aria-current")).toBe("true");
  });
});

describe("NotesSection on a project change", () => {
  it("never shows one project's notes under another's name", async () => {
    let answer: (a: Answer) => void = () => undefined;
    const api = {
      list: vi.fn((target: MemoryTarget) =>
        target.scope === "user"
          ? Promise.resolve(listed([]))
          : target.projectId === PROJECT
            ? Promise.resolve(listed([doc("p1", "old.md", "project")]))
            : new Promise<Answer>((resolve) => (answer = resolve)),
      ),
    } as unknown as MemoryApi;
    const { rerender } = render(
      <NotesSection
        teamId={TEAM}
        api={api}
        activeProjectId={PROJECT}
        projectName="One"
        onOpenNote={vi.fn()}
      />,
    );
    await screen.findByRole("button", { name: "Open note old.md" });
    const OTHER = "00000000-0000-4000-8000-0000000000p2";
    rerender(
      <NotesSection
        teamId={TEAM}
        api={api}
        activeProjectId={OTHER}
        projectName="Two"
        onOpenNote={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Open note old.md" })).toBeNull();
    answer(listed([doc("p2", "new.md", "project")]));
    await screen.findByRole("group", { name: "Project notes (Two)" });
    expect(screen.getByRole("button", { name: "Open note new.md" })).toBeTruthy();
  });
});
