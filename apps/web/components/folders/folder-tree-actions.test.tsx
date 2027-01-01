// @vitest-environment happy-dom
/**
 * Changing a shared folder's files from the rail (KOBE-1204, SV1): upload, rename, move, delete and
 * new folder, each one version, for members who can edit it; the folder is in the sandbox or not.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../../lib/chat/testing/fake/direct-saves";
import { createFilesApi } from "../../lib/files/api";
import { sha256Hex } from "../../lib/files/editor";
import { must } from "../../lib/testing/must";
import { FileBrowser } from "../files/file-browser";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { IconActionProvider } from "../shell/icon-action";

const ROOT = "projects/brand";
const enc = (s: string) => new TextEncoder().encode(s);
let fake: FakeKaiju;
let folder: { readonly id: string } & FakeDirectProject;
let mounted = true;
const put = (path: string, text: string) => fake.workspaceFiles.set(`${ROOT}/${path}`, enc(text));
const live = (path: string) => {
  const bytes = fake.workspaceFiles.get(`${ROOT}/${path}`);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mounted = true;
  fake = new FakeKaiju();
  folder = fake.addSharedFolder("Brand");
  put("plan.md", "plan");
  put("old/a.md", "a");
  put("old/b.md", "b");
  fake.workspaceDirs.add("projects").add(ROOT).add(`${ROOT}/old`);
});
afterEach(cleanup);

const fetchFn: typeof fetch = async (input, init) =>
  !mounted && /^\/v1\/workspace\/files\?path=projects/.test(String(input))
    ? Response.json({ code: "not_found", message: "not there" }, { status: 404 })
    : fake.fetch(input, init);

function Harness() {
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [folders, setFolders] = useState<HTMLElement | null>(null);
  return (
    <div data-kaiju-chat>
      <div ref={setHeader} />
      <div ref={setFolders} />
      <FileBrowser
        api={createFilesApi(fake.teamId, fetchFn)}
        refreshAfterWakeMs={60_000}
        sections={{ projects: null, folders, myFilesActions: header }}
        onOpenFile={() => undefined}
      />
    </div>
  );
}
const tree = () => screen.getByRole("tree", { name: "Shared folders" });
const row = (name: string) => within(tree()).findByRole("treeitem", { name });

async function mount() {
  render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={fake.teamId} fetchFn={fetchFn}>
        <Harness />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  const user = userEvent.setup();
  await waitFor(tree);
  await user.click(await row("Brand"));
  await row("plan.md");
  return user;
}
async function menu(name: string) {
  const user = userEvent.setup();
  await user.click(within(await row(name)).getByRole("button", { name: `Actions for ${name}` }));
  return within(await screen.findByRole("menu", { name: `Actions for ${name}` }));
}
const items = (m: Awaited<ReturnType<typeof menu>>) =>
  m.getAllByRole("menuitem").map((i) => i.textContent);
const choose = async (name: string, item: string) =>
  userEvent.setup().click((await menu(name)).getByRole("menuitem", { name: item }));

for (const here of [true, false]) {
  describe(here ? "a folder in the sandbox" : "a folder that is not in the sandbox", () => {
    beforeEach(() => {
      mounted = here;
    });

    it("renames and moves", async () => {
      const user = await mount();
      (await row("plan.md")).focus();
      await user.keyboard("{F2}");
      const dialog = await screen.findByRole("dialog", { name: /Rename plan\.md/ });
      const field = within(dialog).getByRole("textbox");
      await user.clear(field);
      await user.type(field, "roadmap.md{Enter}");
      await waitFor(() => expect(live("roadmap.md")).toBe("plan"));
      expect(folder.versions).toEqual([
        [
          {
            op: "move",
            path: "plan.md",
            base_sha256: await sha256Hex(enc("plan")),
            to: "roadmap.md",
          },
        ],
      ]);
      await choose("roadmap.md", "Move to…");
      const move = within(await screen.findByRole("dialog", { name: "Move roadmap.md to" }));
      await user.click(move.getByRole("radio", { name: `${ROOT}/old` }));
      await user.click(move.getByRole("button", { name: "Move here" }));
      await waitFor(() => expect(live("old/roadmap.md")).toBe("plan"));
      expect(folder.versions).toHaveLength(2);
    });

    it("deletes a folder inside it for everyone, as one version", async () => {
      const user = await mount();
      await choose("old", "Delete");
      const ask = await screen.findByRole("alertdialog");
      await within(ask).findByText(/its 2 files from Brand for everyone\? Earlier versions stay/);
      await user.click(within(ask).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(folder.versions).toHaveLength(1));
      expect([live("old/a.md"), live("plan.md")]).toEqual([undefined, "plan"]);
    });

    it("uploads into it and makes a folder there, asking about a taken name", async () => {
      const user = await mount();
      await user.upload(screen.getByLabelText("Upload a file to projects/brand"), [
        new File(["mine"], "plan.md"),
      ]);
      const taken = within(await screen.findByRole("alertdialog"));
      await user.click(taken.getByRole("button", { name: "Keep both" }));
      await waitFor(() => expect(live("plan-copy.md")).toBe("mine"));
      expect(live("plan.md")).toBe("plan");
      await row("plan-copy.md");

      await user.click(screen.getByRole("button", { name: "New folder in projects/brand" }));
      await user.type(screen.getByRole("textbox", { name: /New folder in/ }), "drafts{Enter}");
      await waitFor(() => expect(folder.versions).toHaveLength(2));
      expect(folder.versions[1]).toEqual([{ op: "new_folder", path: "drafts" }]);
      expect(await row("drafts")).toBeTruthy();
    });
  });
}

it("the folder itself is managed on its page, not renamed or deleted here", async () => {
  await mount();
  const offered = items(await menu("Brand"));
  expect(offered).toContain("Open folder page");
  for (const gone of ["Rename", "Move to…", "Delete"]) expect(offered).not.toContain(gone);
});

it("a reader gets none of it, and the rail says why", async () => {
  Object.assign(must(fake.projects[0]), { my_role: "reader" });
  const user = await mount();
  expect(screen.queryByLabelText("Upload a file to projects/brand")).toBeNull();
  expect(screen.queryByRole("button", { name: /^New folder in/ })).toBeNull();
  expect(screen.getByText("You can read this folder, not change it.")).toBeTruthy();
  (await row("plan.md")).focus();
  await user.keyboard("{F2}{Delete}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const offered = items(await menu("plan.md"));
  for (const gone of ["Rename", "Move to…", "Delete"]) expect(offered).not.toContain(gone);
  expect(folder.versions).toEqual([]);
});

it("rows are not moved by dragging yet (KOBE-1206)", async () => {
  await mount();
  const plan = await row("plan.md");
  expect((await row("old")).getAttribute("draggable")).toBe("false");
  const data = new Map<string, string>();
  const dataTransfer = {
    files: [],
    items: [],
    get types() {
      return [...data.keys()];
    },
    setData: (k: string, v: string) => void data.set(k, v),
    getData: (k: string) => data.get(k) ?? "",
    setDragImage: () => undefined,
    dropEffect: "none",
    effectAllowed: "all",
  };
  fireEvent.dragStart(plan, { dataTransfer });
  // Not accepted: the browser would show "no drop" there.
  const old = await row("old");
  expect(fireEvent.dragOver(old, { dataTransfer })).toBe(true);
  expect(old.hasAttribute("data-drop-target")).toBe(false);
});
