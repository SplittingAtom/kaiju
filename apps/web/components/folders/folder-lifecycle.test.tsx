// @vitest-environment happy-dom
/**
 * Archive, Unarchive and Delete in a folder's Settings tab (KOBE-1210, ac-3, ac-4; Shared Folders
 * SF7, SF8): what is affected is listed first, and what was listed is what is confirmed.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import {
  answerConfirm,
  forbidNativeConfirm,
  renderTeam,
  stubApi,
  summary,
  type RecordedCall,
} from "../admin/testing";
import { FolderPage } from "./folder-page";

const URL = "/v1/projects/f-1";
const folder = (over: Record<string, unknown> = {}) => ({
  id: "f-1",
  team_id: "t-1",
  slug: "brand",
  name: "Brand",
  description: "",
  instructions: "",
  default_agent_id: null,
  my_role: "owner",
  created_by: "u-me",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
  archived_at: null,
  kind: "folder",
  save_mode: "direct",
  edit_access: "contributors",
  attach_to_new: false,
  ...over,
});
const ARCHIVED = { archived_at: "2026-10-03T10:00:00Z" };
const used = (revision: string, names: readonly string[], attach_to_new = false) => ({
  attach_to_new,
  revision: revision.repeat(64),
  projects: names.map((name) => ({ id: `p-${name}`, name, archived_at: null })),
});
const changed = (now: ReturnType<typeof used>) =>
  [409, { code: "folder_use_changed", message: "Read it again.", used_in: now }] as const;
const file = (path: string) => ({ id: path, project_id: "f-1", path, size_bytes: 1 });
const files = (...paths: string[]) => [200, { files: paths.map(file) }] as const;

type Replies = Parameters<typeof stubApi>[0];
async function open(routes: Replies, as: Parameters<typeof renderTeam>[1] = {}) {
  const calls = stubApi({
    [`GET ${URL}`]: [200, folder()],
    [`GET ${URL}/files`]: files(),
    [`GET ${URL}/used-in`]: [200, used("a", [])],
    ...routes,
  });
  window.history.replaceState(null, "", "/me/folders/f-1#settings");
  const view = renderTeam(<FolderPage folderId="f-1" />, { role: "member", ...as });
  await screen.findByRole("heading", { name: "Settings" });
  return { calls, view };
}
const press = async (name: string) =>
  userEvent.setup().click(await screen.findByRole("button", { name }));
const bodies = (calls: readonly RecordedCall[], method: string) =>
  calls.filter((c) => c.method === method).map((c) => JSON.parse(String(c.body)) as unknown);
const patched = (calls: readonly RecordedCall[]) => bodies(calls, "PATCH");

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Archive (ac-3)", () => {
  it("lists the projects and the mark, and confirms exactly that", async () => {
    const { calls } = await open({
      [`GET ${URL}`]: [
        [200, folder({ attach_to_new: true })],
        [200, folder(ARCHIVED)],
      ],
      [`GET ${URL}/used-in`]: [200, used("a", ["Launch", "Le\u200bgal"], true)],
      [`PATCH ${URL}`]: [200, folder(ARCHIVED)],
    });
    await press("Archive…");
    const dialog = await screen.findByRole("alertdialog", { name: "Archive Brand?" });
    const listed = within(dialog).getByRole("list", { name: "Projects using this folder" });
    expect(
      within(listed)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Launch", "Le\\u200bgal"]);
    expect(dialog.textContent).toContain("unarchiving doesn't bring it back");
    expect(dialog.textContent).toContain("They are private, so they are not counted here.");
    await expectNoAxeViolations(dialog);
    await answerConfirm("Archive Brand?", "Archive folder");
    await screen.findByText("Archived.");
    expect(patched(calls)).toEqual([{ archived: true, confirmed_use: "a".repeat(64) }]);
    expect(await screen.findByRole("button", { name: "Unarchive…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Attach to new/ })).toBeNull();
  });

  it("asks again, with the new list, when somebody attached it meanwhile", async () => {
    const { calls } = await open({
      [`PATCH ${URL}`]: [changed(used("b", ["Launch"])), [200, folder(ARCHIVED)]],
    });
    await press("Archive…");
    expect(await answerConfirm("Archive Brand?", "Archive folder")).toContain(
      "It is not attached to any project.",
    );
    const again = await screen.findByText(/Where it is used has changed/);
    expect(again.closest("[role=alertdialog]")?.textContent).toContain("Launch");
    await answerConfirm("Archive Brand?", "Archive folder");
    await screen.findByText("Archived.");
    expect(patched(calls)).toEqual(
      ["a", "b"].map((r) => ({ archived: true, confirmed_use: r.repeat(64) })),
    );
  });

  it("changes nothing when cancelled, also the second time", async () => {
    const { calls } = await open({ [`PATCH ${URL}`]: changed(used("b", ["Launch"])) });
    await press("Archive…");
    await answerConfirm("Archive Brand?", "Cancel");
    expect(patched(calls)).toEqual([]);
    await press("Archive…");
    await answerConfirm("Archive Brand?", "Archive folder");
    await screen.findByText(/Where it is used has changed/);
    await answerConfirm("Archive Brand?", "Cancel");
    expect(patched(calls)).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks nothing when it can't read where the folder is used", async () => {
    await open({ [`GET ${URL}/used-in`]: [500, { code: "internal", message: "x" }] });
    await press("Archive…");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("is for owners and Workspace admins only", async () => {
    await open({ [`GET ${URL}`]: [200, folder({ my_role: "editor" })] }, { role: "contributor" });
    expect(screen.queryByRole("button", { name: "Archive…" })).toBeNull();
    cleanup();
    await open({ [`GET ${URL}`]: [200, folder({ my_role: null })] }, { role: "team_admin" });
    expect(await screen.findByRole("button", { name: "Archive…" })).toBeTruthy();
  });
});

describe("Unarchive", () => {
  it("says that the mark doesn't come back, and that saving without asking does", async () => {
    const { calls } = await open({
      [`GET ${URL}`]: [
        [200, folder(ARCHIVED)],
        [200, folder()],
      ],
      [`PATCH ${URL}`]: [200, folder()],
    });
    await press("Unarchive…");
    const text = await answerConfirm("Unarchive Brand?", "Unarchive folder");
    expect(text).toContain("New conversations don't get it by themselves, also if they did before");
    expect(text).toContain("Where agents could save to it without asking, they can again.");
    await screen.findByText("Unarchived.");
    expect(patched(calls)).toEqual([{ archived: false }]);
    expect(await screen.findByRole("button", { name: "Archive…" })).toBeTruthy();
  });
});

describe("Delete (ac-4)", () => {
  it("is offered for an empty folder, and lists what it is attached to", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, hash: "#settings", assign });
    const { calls } = await open({
      [`GET ${URL}/used-in`]: [200, used("a", ["Launch"])],
      [`DELETE ${URL}?confirmed_use=${"a".repeat(64)}`]: changed(used("b", ["Launch", "Legal"])),
      [`DELETE ${URL}?confirmed_use=${"b".repeat(64)}`]: [204],
    });
    await press("Delete…");
    const text = await answerConfirm("Delete Brand for good?", "Delete folder");
    expect(text).toContain("Launch");
    expect(text).toContain("its history is deleted too");
    await screen.findByText(/Where it is used has changed/);
    expect(await answerConfirm("Delete Brand for good?", "Delete folder")).toContain("Legal");
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/me/folders"));
    expect(summary(calls).filter((c) => c.startsWith("DELETE"))).toHaveLength(2);
  });

  it.each([
    [["a.md"], {}, "This one has 1 file: delete it first."],
    [["a.md", "b/c.md", "b/.keep"], {}, "This one has 2 files: delete them first."],
    [["a.md"], ARCHIVED, "delete it first, after unarchiving it."],
    [["empty/.keep"], {}, "This one still has empty folders inside"],
  ])("says why not, with %j in it", async (paths, over, why) => {
    await open({
      [`GET ${URL}`]: [200, folder(over)],
      [`GET ${URL}/files`]: files(...paths),
    });
    expect(await screen.findByText(/Only an empty folder can be deleted/)).toBeTruthy();
    expect(screen.getByText(/Only an empty folder/).textContent).toContain(why);
    expect(screen.queryByRole("button", { name: "Delete…" })).toBeNull();
  });

  it("shows a legal hold in the server's words, and a file added meanwhile", async () => {
    const url = `DELETE ${URL}?confirmed_use=${"a".repeat(64)}`;
    await open({
      // The Files tab, this section, and after each refusal.
      [`GET ${URL}/files`]: [files(), files(), files(), files("new.md")],
      [url]: [
        [409, { code: "forbidden", message: "The Workspace is under a legal hold." }],
        [409, { code: "project_in_use", message: "1 files" }],
      ],
    });
    await press("Delete…");
    await answerConfirm("Delete Brand for good?", "Delete folder");
    expect((await screen.findByRole("alert")).textContent).toContain("under a legal hold");
    await press("Delete…");
    await answerConfirm("Delete Brand for good?", "Delete folder");
    await screen.findByText(/This one has 1 file/);
    expect(screen.getByRole("alert").textContent).toContain("Only an empty folder can be deleted.");
  });
});
