// @vitest-environment happy-dom
/**
 * The rail's file actions in a project that saves directly (KOBE-1203, SV1): upload, rename, move,
 * delete and new folder without a checkout, each one version however many files it has, and never
 * over a version the member did not see. The same for a project that is not mounted.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../../lib/chat/testing/fake/direct-saves";
import { createFilesApi } from "../../lib/files/api";
import { sha256Hex } from "../../lib/files/editor";
import { IconActionProvider } from "../shell/icon-action";
import { WorkspaceProjectsProvider } from "../projects/workspace-projects";
import { FileBrowser } from "./file-browser";

const ROOT = "projects/notes";
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
let fake: FakeKaiju;
let project: FakeDirectProject;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  project = fake.addDirectProject("Notes");
  put("plan.md", "plan");
  put("old/a.md", "a");
  put("old/b.md", "b");
  fake.workspaceDirs.add("projects").add(ROOT).add(`${ROOT}/old`).add("mine");
});
afterEach(cleanup);

let mountedHere = true;
/** The fake server; while the project is not mounted the member's own files have no `projects/`. */
const fetchFn: typeof fetch = async (input, init) =>
  !mountedHere && /^\/v1\/workspace\/files\?path=projects/.test(String(input))
    ? Response.json({ code: "not_found", message: "not there" }, { status: 404 })
    : fake.fetch(input, init);

const put = (path: string, text: string) => fake.workspaceFiles.set(`${ROOT}/${path}`, enc(text));
const live = (path: string) => {
  const bytes = fake.workspaceFiles.get(`${ROOT}/${path}`);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};

function Harness() {
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [projects, setProjects] = useState<HTMLElement | null>(null);
  return (
    <div data-kaiju-chat>
      <div ref={setHeader} />
      <div ref={setProjects} />
      <FileBrowser
        api={createFilesApi(fake.teamId, fetchFn)}
        refreshAfterWakeMs={60_000}
        sections={{ projects, folders: null, myFilesActions: header }}
        onOpenFile={() => undefined}
      />
    </div>
  );
}

const row = (name: string) =>
  within(screen.getByRole("tree", { name: "Projects" })).findByRole("treeitem", { name });

/** The rail with the project (and its folder `old`) open. */
async function mount() {
  render(
    <IconActionProvider>
      <WorkspaceProjectsProvider teamId={fake.teamId} fetchFn={fake.fetch}>
        <Harness />
      </WorkspaceProjectsProvider>
    </IconActionProvider>,
  );
  const user = userEvent.setup();
  await waitFor(() => screen.getByRole("tree", { name: "Projects" }));
  await user.click(await row("Notes"));
  await row("plan.md");
  return user;
}

async function choose(name: string, item: string) {
  const user = userEvent.setup();
  await user.click(within(await row(name)).getByRole("button", { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

const dropped = (...files: File[]) => ({
  files,
  types: ["Files"],
  items: files.map((f) => ({ kind: "file", getAsFile: () => f, webkitGetAsEntry: () => null })),
  dropEffect: "none",
  effectAllowed: "all",
  getData: () => "",
  setData: () => undefined,
});
const file = (name: string, text: string) => new File([text], name, { type: "text/plain" });

for (const mounted of [true, false]) {
  describe(mounted ? "a mounted project" : "a project that is not mounted here", () => {
    beforeEach(() => {
      mountedHere = mounted;
    });
    afterEach(() => {
      mountedHere = true;
    });

    it("uploads many files as one version", async () => {
      await mount();
      fireEvent.drop(await row("Notes"), {
        dataTransfer: dropped(file("x.md", "X"), file("y.md", "Y"), file("z.md", "Z")),
      });
      await waitFor(() => expect(project.versions).toHaveLength(1));
      expect(project.versions[0]).toHaveLength(3);
      expect([live("x.md"), live("y.md"), live("z.md")]).toEqual(["X", "Y", "Z"]);
      expect(await row("x.md")).toBeTruthy();
    });

    it("renames a file, and a folder with everything in it, as one version each", async () => {
      const user = await mount();
      await choose("plan.md", "Rename");
      const field = within(
        await screen.findByRole("dialog", { name: /Rename plan\.md/ }),
      ).getByRole("textbox");
      await user.clear(field);
      await user.type(field, "roadmap.md{Enter}");
      await waitFor(() => expect(live("roadmap.md")).toBe("plan"));
      expect(project.versions).toEqual([
        [{ op: "move", path: "plan.md", base_sha256: await sha("plan"), to: "roadmap.md" }],
      ]);
      await choose("old", "Rename");
      const folder = within(await screen.findByRole("dialog", { name: /Rename old/ })).getByRole(
        "textbox",
      );
      await user.clear(folder);
      await user.type(folder, "archive{Enter}");
      await waitFor(() => expect(project.versions).toHaveLength(2));
      expect(project.versions[1]).toHaveLength(2);
      expect([live("archive/a.md"), live("archive/b.md"), live("old/a.md")]).toEqual([
        "a",
        "b",
        undefined,
      ]);
    });

    it("deletes a folder as one version, after saying it goes for everyone", async () => {
      const user = await mount();
      await choose("old", "Delete");
      const confirm = await screen.findByRole("alertdialog");
      await within(confirm).findByText(
        "Delete the folder old and its 2 files from Notes for everyone? Earlier versions stay in its History.",
      );
      await user.click(within(confirm).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(project.versions).toHaveLength(1));
      expect(project.versions[0]?.map((c) => c.op)).toEqual(["delete", "delete"]);
      expect(live("old/a.md")).toBeUndefined();
      expect(live("plan.md")).toBe("plan");
    });
  });
}

describe("nothing of someone else's is lost", () => {
  it("a file changed after the delete question opened is not deleted", async () => {
    const user = await mount();
    await choose("plan.md", "Delete");
    const confirm = await screen.findByRole("alertdialog");
    put("plan.md", "plan, by someone else");
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText(
        /plan\.md was changed by someone else meanwhile, so nothing was deleted/,
      ),
    ).toBeTruthy();
    expect(live("plan.md")).toBe("plan, by someone else");
  });

  it("taken names: nothing is uploaded until the member chooses Keep both or Replace", async () => {
    const user = await mount();
    const drop = async () =>
      fireEvent.drop(await row("Notes"), {
        dataTransfer: dropped(file("plan.md", "mine"), file("new.md", "new")),
      });
    await drop();
    let question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain("plan.md is there already, so nothing is uploaded yet.");
    expect(live("new.md")).toBeUndefined();
    await user.click(within(question).getByRole("button", { name: "Keep both" }));
    await waitFor(() => expect(live("plan-copy.md")).toBe("mine"));
    expect([live("plan.md"), live("new.md")]).toEqual(["plan", "new"]);
    expect(project.versions).toHaveLength(1);

    await drop();
    question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain("plan.md, new.md are there already");
    await user.click(within(question).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(live("plan.md")).toBe("mine"));
    expect(project.versions).toHaveLength(2);
  });

  it("a rename onto a taken name says so and changes nothing", async () => {
    const user = await mount();
    put("roadmap.md", "theirs"); // not listed here yet
    await choose("plan.md", "Rename");
    const field = within(await screen.findByRole("dialog", { name: /Rename plan\.md/ })).getByRole(
      "textbox",
    );
    await user.clear(field);
    await user.type(field, "roadmap.md{Enter}");
    expect(
      await screen.findByText("roadmap.md is there already, so nothing was changed."),
    ).toBeTruthy();
    expect([live("plan.md"), live("roadmap.md")]).toEqual(["plan", "theirs"]);
  });
});

describe("new folder and the menus", () => {
  it("New folder in the project is one version", async () => {
    const user = await mount();
    await user.click(await screen.findByRole("button", { name: "New folder in projects/notes" }));
    await user.type(screen.getByRole("textbox", { name: /New folder in/ }), "drafts{Enter}");
    await waitFor(() => expect(project.versions).toEqual([[{ op: "new_folder", path: "drafts" }]]));
  });

  it("the project's row offers no checkout or commit, and is not called read-only (UI6)", async () => {
    const user = await mount();
    const notes = await row("Notes");
    expect(notes.getAttribute("title")).not.toMatch(/editing|read-only/);
    await user.click(within(notes).getByRole("button", { name: "Actions for Notes" }));
    const menu = await screen.findByRole("menu", { name: "Actions for Notes" });
    expect(menu.textContent).not.toMatch(/check out|commit|update|discard/i);
  });

  it("a reader gets none of it", async () => {
    const made = fake.projects[0];
    if (made) made["my_role"] = "reader";
    await mount();
    fireEvent.drop(await row("Notes"), { dataTransfer: dropped(file("x.md", "X")) });
    expect(await screen.findByText("You can read this project, not change it.")).toBeTruthy();
    expect(project.versions).toHaveLength(0);
  });
});
