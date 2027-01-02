// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { ChatApp } from "../chat/chat-app";
import { must } from "../../lib/testing/must";
import { isMacPlatform } from "../../lib/shell/shortcuts";
import { composer, openRowMenu, pressModShift } from "../chat/testing";

const MOD = () => (isMacPlatform() ? { metaKey: true } : { ctrlKey: true });

interface Seen {
  readonly method: string;
  readonly url: string;
}

type Entry = Record<string, unknown>;
const entry = (name: string, path: string, type: "file" | "dir", area = "workspace"): Entry => ({
  name,
  path,
  type,
  size_bytes: type === "dir" ? null : 2048,
  mtime: "2026-10-01T10:00:00.000Z",
  source: "synced",
  owner: "sandbox",
  area,
});

const TREE: Record<string, Entry[]> = {
  "": [
    entry("notes", "notes", "dir"),
    entry("uploads", "uploads", "dir", "uploads"),
    entry("report.csv", "report.csv", "file"),
  ],
  notes: [entry("todo.md", "notes/todo.md", "file")],
  uploads: [
    entry(
      "0b7f3c1e-2d4a-4e5b-8c6d-7e8f9a0b1c2d",
      "uploads/0b7f3c1e-2d4a-4e5b-8c6d-7e8f9a0b1c2d",
      "dir",
      "uploads",
    ), // a thread's attachments
    entry("brief.pdf", "uploads/brief.pdf", "file", "uploads"),
  ],
};

let seen: Seen[];
let overrides: Record<string, () => Response>;
let fake: FakeKaiju;
let wakeGate: Promise<void>;
let syncGate: Promise<void>;
let syncStatus: string;

/** The workspace routes from TREE; everything else goes to the fake chat server. */
const fetchFn: typeof fetch = async (input, init = {}) => {
  const url = String(input);
  const method = init.method ?? "GET";
  if (!url.startsWith("/v1/workspace/")) return fake.fetch(input, init);
  seen.push({ method, url });
  const key = `${method} ${url.split("?")[0]}`;
  const override = overrides[key];
  if (override) return override();
  if (key === "POST /v1/workspace/wake") {
    await wakeGate;
    return Response.json({ status: "waking" }, { status: 202 });
  }
  if (key === "POST /v1/workspace/sync") {
    await syncGate;
    return Response.json({ status: syncStatus });
  }
  if (key === "GET /v1/workspace/files") {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    const entries = TREE[path];
    if (!entries)
      return Response.json({ code: "not_found", message: "No such file." }, { status: 404 });
    return Response.json({ path, entries });
  }
  if (key === "GET /v1/workspace/file") return new Response("data");
  if (key === "DELETE /v1/workspace/files") return new Response(null, { status: 204 });
  if (key === "POST /v1/workspace/files") {
    return Response.json(entry("up.txt", "up.txt", "file"), { status: 201 });
  }
  return new Response(null, { status: 500 });
};

function mount() {
  window.history.replaceState(null, "", "/");
  return render(<ChatApp fetchFn={fetchFn} eventSource={fake.eventSource} />);
}

/** The rail's Files section, on screen and so listed (KOBE-461). */
async function open() {
  const user = userEvent.setup();
  mount();
  const panel = await screen.findByRole("group", { name: "Workspace Rail sections" });
  await within(panel).findByText("report.csv");
  return { user, panel };
}

/** A row's ⋯ menu (KOBE-292): its item names, or chooses `action` in it. */
async function rowMenu(name: string): Promise<HTMLElement> {
  return openRowMenu(`Actions for ${name}`);
}
const menuNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
async function fileAction(user: ReturnType<typeof userEvent.setup>, name: string, action: string) {
  await user.click(within(await rowMenu(name)).getByRole("menuitem", { name: action }));
}

const wakes = () =>
  seen.filter((s) => s.method === "POST" && s.url === "/v1/workspace/wake").length;
/** Refresh = sync now (KOBE-599): every ask after the first wake. */
const syncs = () =>
  seen.filter((s) => s.method === "POST" && s.url === "/v1/workspace/sync").length;
const rootListings = () =>
  seen.filter((s) => s.method === "GET" && s.url === "/v1/workspace/files").length;

beforeEach(() => {
  seen = [];
  overrides = {};
  fake = new FakeKaiju();
  wakeGate = Promise.resolve();
  syncGate = Promise.resolve();
  syncStatus = "synced";
  sessionStorage.clear();
  localStorage.clear(); // the tree remembers expanded folders (KOBE-304)
  vi.stubGlobal("fetch", fetchFn);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Files in the workspace rail (KOBE-198, ac-3)", () => {
  it("lists /workspace and wakes once Files is on screen, without Open files (KOBE-461 ac-2)", async () => {
    mount();
    const panel = await screen.findByRole("group", { name: "Workspace Rail sections" });
    await within(panel).findByText("report.csv");
    expect(within(panel).queryByRole("button", { name: "Open files" })).toBeNull();
    const folder = (name: string) => within(panel).getByRole("treeitem", { name });
    expect(folder("notes").getAttribute("aria-expanded")).toBe("false");
    expect(folder("uploads").getAttribute("aria-expanded")).toBe("false");
    expect(within(panel).getAllByText("2 KB").length).toBeGreaterThan(0);
    await waitFor(() => expect(wakes()).toBe(1));
    expect(rootListings()).toBe(1);
  });

  it("wakes once, then syncs now and lists again on each Show files, Mod+Shift+F and Refresh (KOBE-599)", async () => {
    const { user } = await open();
    await waitFor(() => expect(wakes()).toBe(1));
    act(() => void pressModShift("F"));
    await waitFor(() =>
      expect(document.activeElement?.id).toBe("kaiju-rail-section-my-files-header"),
    );
    await waitFor(() => expect(syncs()).toBe(1));
    await waitFor(() => expect(rootListings()).toBe(2));
    await user.click(screen.getByRole("button", { name: "Refresh files" }));
    await waitFor(() => expect(syncs()).toBe(2));
    await waitFor(() => expect(rootListings()).toBe(3));
    await user.click(screen.getByRole("button", { name: "Collapse the Workspace Rail" }));
    await user.click(screen.getByRole("button", { name: "Show My Files" }));
    await waitFor(() => expect(syncs()).toBe(3));
    expect(wakes()).toBe(1);
  });

  it("Refresh is busy while the sandbox pushes, and lists only after its push (KOBE-599, ac-1)", async () => {
    let release: () => void = () => {};
    const { user, panel } = await open();
    await waitFor(() => expect(wakes()).toBe(1));
    syncGate = new Promise<void>((r) => (release = r));
    const refresh = within(panel).getByRole("button", { name: "Refresh files" });
    await user.click(refresh);
    await waitFor(() => expect(refresh.getAttribute("aria-busy")).toBe("true"));
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    // Busy: a second click asks nothing more, and nothing lists before the push is in.
    await user.click(refresh);
    expect(syncs()).toBe(1);
    expect(rootListings()).toBe(1);
    TREE[""] = [...(TREE[""] ?? []), entry("fresh.txt", "fresh.txt", "file")];
    try {
      await act(async () => release());
      expect(await within(panel).findByText("fresh.txt")).toBeTruthy();
      await waitFor(() => expect(refresh.getAttribute("aria-busy")).toBe("false"));
      expect(rootListings()).toBe(2);
    } finally {
      TREE[""] = (TREE[""] ?? []).filter((e) => e.name !== "fresh.txt");
    }
  });

  it("keeps its folder and listing through collapse and expand, without waking again (KOBE-461)", async () => {
    const { user, panel } = await open();
    await waitFor(() => expect(wakes()).toBe(1));
    await user.click(within(panel).getByRole("treeitem", { name: "notes" }));
    await within(panel).findByText("todo.md");
    await user.click(screen.getByRole("button", { name: "Collapse the Workspace Rail" }));
    expect(screen.getByText("todo.md").closest("[hidden]")).not.toBeNull(); // hidden, still mounted
    // Mod+B expands it again: the kept listing, no new wake or listing.
    act(() => void fireEvent.keyDown(document.body, { key: "b", code: "KeyB", ...MOD() }));
    await waitFor(() => expect(within(panel).getByText("todo.md").closest("[hidden]")).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(wakes()).toBe(1);
    expect(rootListings()).toBe(1);
  });

  it("/files lists again", async () => {
    const { user } = await open();
    await waitFor(() => expect(wakes()).toBe(1));
    await user.click(await composer());
    await user.keyboard("/files");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(syncs()).toBe(1));
    await waitFor(() => expect(rootListings()).toBe(2));
  });

  it("wakes nothing on a load with the rail collapsed, and lists when it expands (KOBE-461 ac-2)", async () => {
    fake.preferences = { rail_collapsed: true };
    const user = userEvent.setup();
    mount();
    await screen.findByRole("heading", { name: "Finance" });
    await screen.findByRole("button", { name: "Show My Files" });
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Show My Files" }));
    const panel = await screen.findByRole("group", { name: "Workspace Rail sections" });
    await within(panel).findByText("report.csv");
    // The ask that brought Files on screen is its one listing.
    await waitFor(() => expect(wakes()).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(wakes()).toBe(1);
    expect(rootListings()).toBe(1);
  });

  it("puts Upload and Refresh files in the My Files header, once each (KOBE-1129 WR-9)", async () => {
    const { user, panel } = await open();
    await waitFor(() => expect(wakes()).toBe(1));
    const upload = within(panel).getByLabelText("Upload a file to My files");
    expect(upload.closest('[data-kaiju-section-header="my-files"]')).not.toBeNull();
    const refresh = within(panel).getByRole("button", { name: "Refresh files" });
    expect(within(panel).getAllByRole("button", { name: "Refresh files" })).toEqual([refresh]);
    expect(refresh.closest('[data-kaiju-section-header="my-files"]')).not.toBeNull();
    await user.click(refresh);
    await waitFor(() => expect(syncs()).toBe(1));
    await waitFor(() => expect(rootListings()).toBe(2));
  });

  it("is gone from the canvas: the old side panel is removed", async () => {
    await open();
    act(() => void pressModShift("F"));
    const artifact = document.querySelector('[data-shell-region="artifact"]');
    expect(artifact?.childElementCount).toBe(0);
    expect(screen.queryByRole("region", { name: "Workspace files" })).toBeNull();
  });

  it("shows the last synced listing while waking, then refreshes", async () => {
    let release: () => void = () => {};
    wakeGate = new Promise<void>((r) => (release = r));
    const { panel } = await open();
    expect(await within(panel).findByText(/last synced/i)).toBeTruthy();
    const before = seen.filter((s) => s.url.startsWith("/v1/workspace/files")).length;
    await act(async () => release());
    // The refresh is a timer after the wake (4 s): wait for its request rather than racing it.
    await waitFor(
      () =>
        expect(seen.filter((s) => s.url.startsWith("/v1/workspace/files")).length).toBeGreaterThan(
          before,
        ),
      { timeout: 6000 },
    );
    await waitFor(() => expect(within(panel).queryByText(/last synced/i)).toBeNull());
  }, 10000);

  it("a Refresh that finds the sandbox asleep shows the last synced files until it wakes (KOBE-599)", async () => {
    const { user, panel } = await open();
    await waitFor(() => expect(wakes()).toBe(1));
    await waitFor(() => expect(within(panel).queryByText(/last synced/i)).toBeNull(), {
      timeout: 6000,
    });
    syncStatus = "asleep";
    await user.click(within(panel).getByRole("button", { name: "Refresh files" }));
    expect(await within(panel).findByText(/last synced/i)).toBeTruthy();
    const before = rootListings();
    await waitFor(() => expect(rootListings()).toBeGreaterThan(before), { timeout: 6000 });
    await waitFor(() => expect(within(panel).queryByText(/last synced/i)).toBeNull());
  }, 15000);

  it("lists again by itself when the workspace changes, keeping open folders open (KOBE-599, ac-2)", async () => {
    const { user, panel } = await open();
    await user.click(within(panel).getByRole("treeitem", { name: "notes" }));
    await within(panel).findByText("todo.md");
    await waitFor(() => expect(fake.workspaceEvents.open).toBe(1));
    const notes = () => seen.filter((s) => s.url === "/v1/workspace/files?path=notes").length;
    const [rootBefore, notesBefore] = [rootListings(), notes()];
    TREE.notes = [...(TREE.notes ?? []), entry("pushed.md", "notes/pushed.md", "file")];
    try {
      // A burst of pushes lists once.
      act(() => {
        fake.workspaceEvents.bump();
        fake.workspaceEvents.bump();
      });
      expect(await within(panel).findByText("pushed.md")).toBeTruthy();
      expect(rootListings()).toBe(rootBefore + 1);
      expect(notes()).toBe(notesBefore + 1);
      expect(
        within(panel).getByRole("treeitem", { name: "notes" }).getAttribute("aria-expanded"),
      ).toBe("true");
      expect(syncs()).toBe(0);
    } finally {
      TREE.notes = (TREE.notes ?? []).filter((e) => e.name !== "pushed.md");
    }
  });

  it("opens a folder in place and closes it again (the tree replaced the breadcrumb, KOBE-304)", async () => {
    const { user, panel } = await open();
    await user.click(within(panel).getByRole("treeitem", { name: "notes" }));
    await within(panel).findByText("todo.md");
    expect(seen.some((s) => s.url === "/v1/workspace/files?path=notes")).toBe(true);
    expect(within(panel).getByText("report.csv")).toBeTruthy();
    await user.click(within(panel).getByRole("treeitem", { name: "notes" }));
    await waitFor(() => expect(within(panel).queryByText("todo.md")).toBeNull());
  });

  it("each row has one ⋯ menu: Open, Download, Copy path, Delete (KOBE-292, ac-3)", async () => {
    const { user, panel } = await open();
    // No loose row icons any more.
    expect(within(panel).queryByRole("button", { name: "Download report.csv" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Delete report.csv" })).toBeNull();
    const button = within(panel).getByRole("button", { name: "Actions for report.csv" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    // KOBE-304's compact rows take the 24 px button (WCAG 2.5.8's minimum; was 32 px, KOBE-269).
    expect(button.className).toMatch(/\bsize-6\b/);
    const menu = await rowMenu("report.csv");
    expect(menu.closest("[data-kaiju-chat]")).not.toBeNull();
    // Rename and Move to… since the move API (KOBE-304); Mention in message for files (KOBE-374);
    // History for text files (KOBE-877).
    expect(menuNames(menu)).toEqual([
      "Open",
      "Mention in message",
      "Download",
      "History",
      "Rename",
      "Move to…",
      "Copy path",
      "Delete",
    ]);
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(button);
    expect(menuNames(await rowMenu("notes"))).toEqual([
      "Open",
      "Rename",
      "Move to…",
      "Copy path",
      "Delete",
    ]);
    await user.keyboard("{Escape}");

    await fileAction(user, "notes", "Open");
    expect(await within(panel).findByText("todo.md")).toBeTruthy();
    await fileAction(user, "todo.md", "Copy path");
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe("notes/todo.md"));
    expect(await within(panel).findByText("Copied the path of todo.md")).toBeTruthy();
  });

  it("a file's menu says which threads used it; choosing one opens that thread (KOBE-612, TFM4)", async () => {
    const budget = fake.addThread("Budget");
    overrides["GET /v1/workspace/file-threads"] = () =>
      Response.json({
        files: [
          {
            path: "report.csv",
            threads: [
              {
                thread_id: budget,
                title: "Budget",
                access: "write",
                last_at: "2026-11-10T10:00:00Z",
              },
            ],
            more: 2,
          },
        ],
      });
    const { user } = await open();
    await waitFor(() =>
      expect(seen.some((s) => s.url.startsWith("/v1/workspace/file-threads?paths="))).toBe(true),
    );
    const read = must(seen.find((s) => s.url.startsWith("/v1/workspace/file-threads")));
    expect(read.url).toBe("/v1/workspace/file-threads?paths=report.csv");
    const menu = await rowMenu("report.csv");
    const item = await within(menu).findByRole("menuitem", { name: /Used in \(3 threads\)/ });
    item.focus();
    await user.keyboard("{ArrowRight}");
    const sub = await screen.findByRole("menu", { name: /Used in/ });
    within(sub).getByRole("menuitem", { name: "Budget" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(fake.requests.some((r) => r.path.startsWith(`/v1/threads/${budget}`))).toBe(true),
    );
    // A folder offers no such item.
    await user.keyboard("{Escape}");
    expect(menuNames(await rowMenu("notes"))).not.toContain("Used in");
  });

  it("opens a file from its menu in the canvas", async () => {
    const { user } = await open();
    await fileAction(user, "report.csv", "Open");
    expect(await screen.findByRole("tab", { name: "report.csv", selected: true })).toBeTruthy();
  });

  it("downloads a file", async () => {
    const create = vi.fn(() => "blob:x");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { user } = await open();
    await fileAction(user, "report.csv", "Download");
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(seen.some((s) => s.url === "/v1/workspace/file?path=report.csv")).toBe(true);
    expect(revoke).toHaveBeenCalled();
  });

  it("asks before deleting, and deletes on confirm", async () => {
    const { user, panel } = await open();
    await fileAction(user, "report.csv", "Delete");
    // The confirm mounts after the menu closes: wait for it (flaked once on a loaded runner).
    const confirm = await within(panel).findByRole("alertdialog");
    expect(confirm.textContent).toMatch(/report\.csv/);
    // The confirm keeps the focus the menu would give back to its button.
    await waitFor(() =>
      expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" })),
    );
    expect(seen.some((s) => s.method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(
        seen.some((s) => s.method === "DELETE" && s.url === "/v1/workspace/files?path=report.csv"),
      ).toBe(true),
    );
    await waitFor(() => expect(within(panel).queryByRole("alertdialog")).toBeNull());
  });

  it("cancelling the confirmation deletes nothing", async () => {
    const { user, panel } = await open();
    await fileAction(user, "report.csv", "Delete");
    await user.click(await within(panel).findByRole("button", { name: "Cancel" }));
    expect(within(panel).queryByRole("alertdialog")).toBeNull();
    // The focus is back on the row (KOBE-304: the tree's row, which owns the tab stop).
    expect(document.activeElement).toBe(
      within(panel).getByRole("treeitem", { name: "report.csv" }),
    );
    expect(seen.some((s) => s.method === "DELETE")).toBe(false);
  });

  it("explains a legal hold on delete", async () => {
    overrides["DELETE /v1/workspace/files"] = () =>
      Response.json({ code: "legal_hold", message: "held" }, { status: 409 });
    const { user, panel } = await open();
    await fileAction(user, "report.csv", "Delete");
    await user.click(
      within(within(panel).getByRole("alertdialog")).getByRole("button", { name: "Delete" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toMatch(/legal hold/i);
  });

  it("treats the current 409 read_only as a legal hold", async () => {
    overrides["DELETE /v1/workspace/files"] = () =>
      Response.json({ code: "read_only", message: "under a legal hold" }, { status: 409 });
    const { user, panel } = await open();
    await fileAction(user, "report.csv", "Delete");
    await user.click(
      within(within(panel).getByRole("alertdialog")).getByRole("button", { name: "Delete" }),
    );
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/legal hold/i);
  });

  it("marks uploads and projects read-only, with no upload there; rail drops can be deleted", async () => {
    const { user, panel } = await open();
    expect(within(panel).getAllByText("Read-only").length).toBeGreaterThan(0);
    // Read-only rows offer no Delete (KOBE-292: in their menus).
    expect(menuNames(await rowMenu("uploads"))).toEqual(["Open", "Copy path"]);
    await user.keyboard("{Escape}");
    await user.click(within(panel).getByRole("treeitem", { name: "uploads" }));
    await within(panel).findByText("brief.pdf");
    expect(menuNames(await rowMenu("0b7f3c1e-2d4a-4e5b-8c6d-7e8f9a0b1c2d"))).toEqual([
      "Open",
      "Copy path",
    ]);
    await user.keyboard("{Escape}");
    // A file directly in uploads/ is a rail drop (KOBE-199): its owner may delete it.
    expect(menuNames(await rowMenu("brief.pdf"))).toEqual([
      "Open",
      "Mention in message",
      "Download",
      "Rename",
      "Move to…",
      "Copy path",
      "Delete",
    ]);
    await user.keyboard("{Escape}");
    expect(within(panel).queryByLabelText(/Upload a file/)).toBeNull();
    expect(within(panel).getByText(/read-only/i, { selector: "p" })).toBeTruthy();
  });

  it("uploads into the current folder", async () => {
    const { user, panel } = await open();
    await user.click(within(panel).getByRole("treeitem", { name: "notes" }));
    await within(panel).findByText("todo.md");
    const input = within(panel).getByLabelText("Upload a file to notes");
    await user.upload(input, new File(["hello"], "up.txt", { type: "text/plain" }));
    await waitFor(() =>
      expect(seen.some((s) => s.method === "POST" && s.url === "/v1/workspace/files")).toBe(true),
    );
    await waitFor(() => expect(within(panel).getByText(/Uploaded up\.txt/)).toBeTruthy());
  });

  it("shows a read-only error from an upload", async () => {
    overrides["POST /v1/workspace/files"] = () =>
      Response.json({ code: "already_exists", message: "up.txt already exists." }, { status: 409 });
    const { user, panel } = await open();
    await user.upload(
      within(panel).getByLabelText("Upload a file to My files"),
      new File(["x"], "up.txt"),
    );
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/already exists/);
  });

  it("shows a listing error", async () => {
    overrides["GET /v1/workspace/files"] = () =>
      Response.json(
        { code: "sandbox_unavailable", message: "Workspace storage is not configured." },
        { status: 503 },
      );
    mount();
    const panel = await screen.findByRole("group", { name: "Workspace Rail sections" });
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/Workspace storage/);
  });
});

describe("sync conflicts no thread wrote (KOBE-492)", () => {
  const COPY = "report.conflict-20261023T120000Z.csv";
  const conflictRow = {
    id: "22222222-2222-4222-8222-222222222222",
    path: "report.csv",
    conflict_path: COPY,
    member_sha256: "a".repeat(64),
    agent_sha256: "b".repeat(64),
    created_at: "2026-10-23T12:00:00.000Z",
  };

  it("shows them in the Files rail with the same actions; Dismiss settles", async () => {
    let listed = [conflictRow];
    overrides["GET /v1/workspace/sync-conflicts"] = () => Response.json({ conflicts: listed });
    overrides[`POST /v1/workspace/sync-conflicts/${conflictRow.id}`] = () => {
      listed = [];
      return new Response(null, { status: 204 });
    };
    mount();
    const panel = await screen.findByRole("group", { name: "Workspace Rail sections" });
    expect(
      await within(panel).findByText(
        `The agent's change to report.csv conflicted with your save. Your version was kept; the agent's is in ${COPY}.`,
      ),
    ).toBeTruthy();
    for (const name of ["Open both", "Compare", "Delete the copy"]) {
      expect(within(panel).getByRole("button", { name })).toBeTruthy();
    }
    await userEvent
      .setup()
      .click(
        within(panel).getByRole("button", { name: "Dismiss the conflict notice for report.csv" }),
      );
    await waitFor(() =>
      expect(seen).toContainEqual({
        method: "POST",
        url: `/v1/workspace/sync-conflicts/${conflictRow.id}`,
      }),
    );
    expect(within(panel).queryByText(/conflicted with your save/)).toBeNull();
  });

  it("Delete the copy asks first, then deletes and resolves", async () => {
    overrides["GET /v1/workspace/sync-conflicts"] = () =>
      Response.json({ conflicts: [conflictRow] });
    overrides[`POST /v1/workspace/sync-conflicts/${conflictRow.id}`] = () =>
      new Response(null, { status: 204 });
    mount();
    const panel = await screen.findByRole("group", { name: "Workspace Rail sections" });
    await within(panel).findByText(/conflicted with your save/);
    const user = userEvent.setup();
    await user.click(within(panel).getByRole("button", { name: "Delete the copy" }));
    const confirm = within(panel).getByRole("group", { name: `Delete ${COPY}?` });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(seen.map((s) => `${s.method} ${s.url.split("?")[0]}`)).toEqual(
        expect.arrayContaining([
          "DELETE /v1/workspace/files",
          `POST /v1/workspace/sync-conflicts/${conflictRow.id}`,
        ]),
      ),
    );
  });
});

describe("Promote to project… from the rail (KOBE-586, PF1, PF6)", () => {
  it("is offered to contributors only, and a new conversation takes the new project", async () => {
    fake.teamRole = "contributor";
    const { user } = await open();
    const menu = await rowMenu("notes");
    expect(menuNames(menu)).toContain("Promote to project…");
    await user.click(within(menu).getByRole("menuitem", { name: "Promote to project…" }));
    const dialog = await screen.findByRole("dialog", { name: "Promote notes to a project" });
    await screen.findByText(/files? moves?\.$/);
    await user.click(within(dialog).getByRole("button", { name: "Promote" }));
    expect(
      await screen.findByRole("heading", { level: 2, name: "New conversation in notes" }),
    ).toBeTruthy();
    expect(
      fake.requests.some((r) => r.method === "POST" && r.path === "/v1/projects/from-folder"),
    ).toBe(true);
  });

  it("is hidden for members", async () => {
    fake.teamRole = "member";
    await open();
    expect(menuNames(await rowMenu("notes"))).not.toContain("Promote to project…");
  });
});
