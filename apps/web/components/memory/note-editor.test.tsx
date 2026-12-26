// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import axe from "axe-core";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../../lib/api/client";
import type { MemoryApi, MemoryDocDetail, MemoryTarget } from "../../lib/memory/api";
import { must } from "../../lib/testing/must";
import { IconActionProvider } from "../shell/icon-action";
import { KaijuToaster } from "../shell/kaiju-toaster";
import { NoteTabContent as Tab } from "./note-tab";

/**
 * KOBE-1055 (MN-3): a note tab is the file editor for members who may change the note: Raw edits
 * save through the memory API at the version read (`expected_version`, never the file API); a
 * note changed meanwhile says so (Reload, or Keep mine as a new version); History lists the
 * note's versions with Restore; Delete has Undo. Readers get the same view read-only.
 */
const Note = (props: Parameters<typeof Tab>[0]): ReactElement => (
  <IconActionProvider>
    <Tab {...props} />
  </IconActionProvider>
);

const DOC = "0c0ffee0-0000-4000-8000-00000000000a";
const PROJECT = "0c0ffee0-0000-4000-8000-000000000101";

function doc(over: Partial<MemoryDocDetail> = {}): MemoryDocDetail {
  const currentVersion = over.currentVersion ?? 2;
  return {
    id: DOC,
    scope: "user",
    path: "topics/markets.md",
    currentVersion,
    sizeBytes: 10,
    updatedAt: "2026-12-20T10:00:00Z",
    updatedBy: null,
    projectId: null,
    canEdit: true,
    content: "# Markets\n",
    ...over,
    versions: over.versions ?? history(currentVersion),
  };
}

/** Versions 1..n, newest first; the newest written by the agent. */
function history(n: number): MemoryDocDetail["versions"] {
  return Array.from({ length: n }, (_, i) => ({
    version: n - i,
    sizeBytes: 10,
    createdAt: "2026-12-20T10:00:00Z",
    source: i === 0 ? ("agent" as const) : ("panel" as const),
  }));
}

const ok = <T,>(data: T): ApiResult<T> => ({ ok: true, status: 200, data });
const conflict: ApiResult<never> = {
  ok: false,
  error: { status: 409, code: "version_conflict", message: "stale" },
};

/** A memory API over one stored note: puts honour `expectedVersion` as the server does. */
function memory(start: MemoryDocDetail) {
  let stored = start;
  let deleted = false;
  const puts: { target: MemoryTarget; path: string; content: string; expected?: number }[] = [];
  const bump = (content: string): MemoryDocDetail =>
    doc({
      ...stored,
      content,
      currentVersion: stored.currentVersion + 1,
      versions: history(stored.currentVersion + 1),
    });
  const api = {
    list: vi.fn(),
    get: vi.fn(async () =>
      deleted
        ? ({
            ok: false,
            error: { status: 404, code: "memory_not_found", message: "gone" },
          } as const)
        : ok(stored),
    ),
    put: vi.fn(async (target: MemoryTarget, path: string, content: string, expected?: number) => {
      puts.push({ target, path, content, ...(expected === undefined ? {} : { expected }) });
      if (expected !== stored.currentVersion) return conflict;
      stored = bump(content);
      return ok(stored);
    }),
    remove: vi.fn(async () => {
      deleted = true;
      return { ok: true, status: 204, data: undefined } as const;
    }),
    restore: vi.fn(async (_id: string, version: number) => {
      deleted = false;
      stored = bump(`restored ${version}`);
      return ok(stored);
    }),
  };
  return {
    api: api as unknown as MemoryApi & typeof api,
    puts,
    /** Someone else (the agent) writes a newer version. */
    agentWrites: (content: string) => {
      stored = bump(content);
    },
  };
}

const props = (api: MemoryApi, shown = true) => ({
  teamId: "t",
  docId: DOC,
  titleId: "title-1",
  shown,
  onTitle: vi.fn(),
  api,
});

async function editorView(label: string): Promise<EditorView> {
  const content = await screen.findByLabelText(label);
  return must(EditorView.findFromDOM(content as HTMLElement));
}
function replaceText(view: EditorView, text: string) {
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}

afterEach(cleanup);

describe("note editor (MN-3)", () => {
  it("edits in Raw and saves through the memory API at the version read", async () => {
    const m = memory(doc());
    render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Markets" })).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Raw" }));
    replaceText(await editorView("Edit markets.md"), "# Markets\n\nVienna\n");
    expect(await screen.findByText("Unsaved changes.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved as version 3.")).toBeTruthy();
    expect(m.puts).toEqual([
      {
        target: { scope: "user" },
        path: "topics/markets.md",
        content: "# Markets\n\nVienna\n",
        expected: 2,
      },
    ]);
    expect(screen.getByText("My notes · topics/markets.md · version 3")).toBeTruthy();
    // Edit in My memory stays.
    expect(screen.getByRole("link", { name: "Edit in My memory" })).toBeTruthy();
  });

  it("saves a project note with its project id (editors save directly)", async () => {
    const m = memory(doc({ scope: "project", projectId: PROJECT, path: "a.md" }));
    render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    replaceText(await editorView("Edit a.md"), "new\n");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved as version 3.");
    expect(m.puts[0]?.target).toEqual({ scope: "project", projectId: PROJECT });
  });

  it("a save refused because the note changed: Keep mine saves over the newest as a new version", async () => {
    const m = memory(doc());
    render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    replaceText(await editorView("Edit markets.md"), "mine\n");
    m.agentWrites("theirs\n"); // version 3
    await user.click(screen.getByRole("button", { name: "Save" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This note changed since you opened it");
    expect(alert.textContent).toContain("nothing was saved");
    await user.click(within(alert).getByRole("button", { name: "Keep mine" }));
    expect(await screen.findByText("Saved as version 4.")).toBeTruthy();
    expect(m.puts.map((p) => [p.content, p.expected])).toEqual([
      ["mine\n", 2],
      ["mine\n", 3],
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a newer version read while editing shows the notice; Reload takes it", async () => {
    const m = memory(doc());
    const { rerender } = render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    replaceText(await editorView("Edit markets.md"), "mine\n");
    m.agentWrites("theirs\n");
    rerender(<Note {...props(m.api, false)} />);
    rerender(<Note {...props(m.api, true)} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This note changed while you were editing");
    await user.click(within(alert).getByRole("button", { name: "Reload" }));
    await waitFor(async () =>
      expect((await editorView("Edit markets.md")).state.doc.toString()).toBe("theirs\n"),
    );
    expect(screen.queryByText("Unsaved changes.")).toBeNull();
    expect(m.puts).toEqual([]);
  });

  it("History lists the versions and restores one as the newest", async () => {
    const m = memory(doc({ currentVersion: 3 }));
    render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Markets" });
    await user.click(screen.getByRole("button", { name: "History" }));
    const list = await screen.findByRole("list", { name: "Versions of markets.md" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Version 3 · written by the agent"),
      expect.stringContaining("Version 2 · edited by a person"),
      expect.stringContaining("Version 1 · edited by a person"),
    ]);
    expect(within(must(rows[0])).queryByRole("button")).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Restore version 1" }));
    expect(await screen.findByText("Restored version 1 as version 4.")).toBeTruthy();
    expect(m.api.restore).toHaveBeenCalledWith(DOC, 1);
  });

  it("History's Restore waits for unsaved changes", async () => {
    const m = memory(doc());
    render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Raw" }));
    replaceText(await editorView("Edit markets.md"), "mine\n");
    await user.click(screen.getByRole("button", { name: "History" }));
    const restore = await screen.findByRole("button", { name: "Restore version 1" });
    expect((restore as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("note").textContent).toBe(
      "Save or discard your unsaved changes first.",
    );
  });

  it("Delete removes the note and Undo brings it back", async () => {
    const m = memory(doc());
    render(
      <>
        <Note {...props(m.api)} />
        <KaijuToaster />
      </>,
    );
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Markets" });
    await user.click(screen.getByRole("button", { name: "Delete" }));
    // KOBE-1115: one announcement, the toast; the tab keeps its own Undo.
    const deleted = await screen.findByText("Deleted markets.md.");
    expect(deleted.closest("[data-kaiju-toast]")).not.toBeNull();
    expect(
      screen.getByText("markets.md is deleted.").closest("[aria-live], [role=status]"),
    ).toBeNull();
    expect(m.api.remove).toHaveBeenCalledWith(DOC);
    const undo = within(deleted.closest("[data-kaiju-toast]") as HTMLElement).getByRole("button", {
      name: "Undo",
    });
    await user.click(undo);
    expect(await screen.findByText("Restored version 2 as version 3.")).toBeTruthy();
    expect(m.api.restore).toHaveBeenCalledWith(DOC, 2);
  });

  it("a reader gets the read-only view: no Save, History or Delete, axe clean", async () => {
    const m = memory(doc({ scope: "project", projectId: PROJECT, canEdit: false }));
    render(<Note {...props(m.api)} />);
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Markets" })).toBeTruthy();
    expect(screen.getByText(/You can read this project's notes but not change them/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Raw" }));
    const view = await editorView("Edit markets.md");
    expect(view.state.readOnly).toBe(true);
    const found = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
