// @vitest-environment happy-dom
/**
 * New folder in the Workspace Rail's My Files header (KOBE-1133, WR-9): the header action opens an
 * inline name field for the focused folder; Create calls `POST /v1/workspace/files/folder` and the
 * new folder shows and takes the focus; Escape or Cancel closes it; a refusal shows as a toast
 * and keeps the field open; read-only folders (thread uploads, projects not checked out, the
 * drop folder) offer no New folder.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFilesApi } from "../../lib/files/api";
import { toast } from "../../lib/ui/toast";
import { IconActionProvider } from "../shell/icon-action";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { routedFetch, TEAM } from "../projects/workspace-testing";
import { FileBrowser } from "./file-browser";

const entry = (path: string, type: "file" | "dir") => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type,
  size_bytes: type === "dir" ? null : 10,
  mtime: "2026-11-01T10:00:00Z",
  source: "synced",
  area: path.startsWith("uploads") ? "uploads" : "workspace",
});
const listing = (path: string, entries: ReturnType<typeof entry>[]) =>
  [200, { path, entries }] as const;

let routes: Parameters<typeof routedFetch>[0];

beforeEach(() => {
  routes = {
    "POST /v1/workspace/wake": [202, { status: "waking" }],
    "GET /v1/workspace/files": [
      listing("", [entry("notes", "dir"), entry("uploads", "dir")]),
      listing("", [entry("Drafts", "dir"), entry("notes", "dir"), entry("uploads", "dir")]),
    ],
    "GET /v1/workspace/files?path=notes": listing("notes", [entry("notes/todo.md", "file")]),
    "GET /v1/workspace/files?path=uploads": listing("uploads", [entry("uploads/a.pdf", "file")]),
    "GET /v1/projects": [200, { projects: [] }],
    "GET /v1/me/checkouts": [200, { checkouts: [] }],
    "POST /v1/workspace/files/folder": [201, { path: "Drafts" }],
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The FileBrowser in accordion mode, its header actions portalled into a My Files header. */
function Harness({ fetchFn }: { readonly fetchFn: typeof fetch }) {
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [projects, setProjects] = useState<HTMLElement | null>(null);
  return (
    <div data-kaiju-chat>
      <div data-testid="my-files-header" ref={setHeader} />
      <div ref={setProjects} />
      <FileBrowser
        api={createFilesApi(TEAM, fetchFn)}
        refreshAfterWakeMs={60_000}
        sections={{ projects, folders: null, myFilesActions: header }}
      />
    </div>
  );
}

function mount() {
  const { fetchFn, calls } = routedFetch(routes);
  render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={TEAM} fetchFn={fetchFn}>
        <Harness fetchFn={fetchFn} />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  return calls;
}

const header = () => screen.getByTestId("my-files-header");
const myFiles = () => screen.getByRole("tree", { name: "My files" });
const creates = (calls: ReturnType<typeof mount>) =>
  calls.filter((c) => c.method === "POST" && c.url === "/v1/workspace/files/folder");

describe("New folder in the My Files header (KOBE-1133)", () => {
  it("names the folder inline and creates it in My files; the new folder shows and is focused", async () => {
    const user = userEvent.setup();
    const calls = mount();
    await within(myFiles()).findByRole("treeitem", { name: "notes" });
    const button = within(header()).getByRole("button", { name: "New folder in My files" });
    await user.click(button);
    const field = screen.getByRole("textbox", { name: "New folder in My files" });
    expect(document.activeElement).toBe(field);
    await user.type(field, "Drafts{Enter}");
    await waitFor(() => expect(creates(calls)).toHaveLength(1));
    expect(creates(calls)[0]?.body).toEqual({ path: "", name: "Drafts" });
    const made = await within(myFiles()).findByRole("treeitem", { name: "Drafts" });
    await waitFor(() => expect(document.activeElement).toBe(made));
    expect(screen.queryByRole("textbox", { name: /New folder/ })).toBeNull();
    expect(screen.getByText("Created the folder Drafts")).toBeTruthy();
  });

  it("creates inside the focused folder", async () => {
    routes["POST /v1/workspace/files/folder"] = [201, { path: "notes/old" }];
    const user = userEvent.setup();
    const calls = mount();
    await user.click(await within(myFiles()).findByRole("treeitem", { name: "notes" }));
    await within(myFiles()).findByRole("treeitem", { name: "todo.md" });
    await user.click(within(header()).getByRole("button", { name: "New folder in notes" }));
    await user.type(screen.getByRole("textbox", { name: "New folder in notes" }), "old");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(creates(calls)[0]?.body).toEqual({ path: "notes", name: "old" }));
  });

  it("Escape and Cancel close the field without creating anything; an empty name cannot be sent", async () => {
    const user = userEvent.setup();
    const calls = mount();
    await within(myFiles()).findByRole("treeitem", { name: "notes" });
    const button = within(header()).getByRole("button", { name: "New folder in My files" });
    await user.click(button);
    expect((screen.getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: /New folder/ })).toBeNull();
    await user.click(button);
    await user.type(screen.getByRole("textbox", { name: /New folder/ }), "x");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: /New folder/ })).toBeNull();
    expect(creates(calls)).toHaveLength(0);
  });

  it("shows a refusal as an error toast and keeps the name to correct", async () => {
    routes["POST /v1/workspace/files/folder"] = [
      409,
      { code: "already_exists", message: "A file or folder with that name already exists." },
    ];
    const error = vi.spyOn(toast, "error").mockReturnValue("t");
    const user = userEvent.setup();
    mount();
    await within(myFiles()).findByRole("treeitem", { name: "notes" });
    await user.click(within(header()).getByRole("button", { name: "New folder in My files" }));
    const field = screen.getByRole("textbox", { name: "New folder in My files" });
    await user.type(field, "notes{Enter}");
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "The folder could not be created",
        expect.objectContaining({
          description: "A file or folder with that name already exists.",
        }),
      ),
    );
    expect((screen.getByRole("textbox", { name: /New folder/ }) as HTMLInputElement).value).toBe(
      "notes",
    );
  });

  it("is not offered in a folder that takes no new folders (the drop folder uploads/)", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await within(myFiles()).findByRole("treeitem", { name: "uploads" }));
    await within(myFiles()).findByRole("treeitem", { name: "a.pdf" });
    await waitFor(() =>
      expect(within(header()).queryByRole("button", { name: /New folder/ })).toBeNull(),
    );
  });
});
