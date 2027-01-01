// @vitest-environment happy-dom
/**
 * A shared folder's file in the editor (KOBE-1204, SV1): members who can edit save straight to the
 * folder, whether or not it is in their sandbox; readers only read. Whoever loses the right to edit,
 * or whose folder is archived, while the editor is open keeps their text and is told what happened.
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openApp } from "../chat/testing";
import { tabsKey } from "../../lib/chat/canvas-tabs";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import type { FakeDirectProject } from "../../lib/chat/testing/fake/direct-saves";
import { sha256Hex } from "../../lib/files/editor";
import { must } from "../../lib/testing/must";

const ROOT = "projects/brand/";
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => sha256Hex(enc(s));
let fake: FakeKaiju;
let folder: { readonly id: string } & FakeDirectProject;
let mounted = true;

const live = (path: string) => {
  const bytes = fake.workspaceFiles.get(path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};
/** What the server says of the folder from now on. */
const change = (over: Record<string, unknown>) =>
  Object.assign(must(fake.projects.find((p) => p.id === folder.id)), over);

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mounted = true;
  fake = new FakeKaiju();
  // While the folder is not in the sandbox, the member's own files have nothing of it.
  const fetchFn: typeof fetch = async (input, init) =>
    !mounted && /^\/v1\/workspace\/files?\?path=projects/.test(String(input))
      ? Response.json({ code: "not_found", message: "not there" }, { status: 404 })
      : fake.fetch(input, init);
  vi.stubGlobal("fetch", fetchFn);
  folder = fake.addSharedFolder("Brand");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.findByRole("button", { name });
const view = async () =>
  must(EditorView.findFromDOM((await screen.findByLabelText("Edit plan.md")) as HTMLElement));
const type = (v: EditorView, text: string) =>
  act(() => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }));

/** The folder's plan.md open in Raw. */
async function open() {
  fake.workspaceFiles.set(`${ROOT}plan.md`, enc("one\n"));
  const thread = fake.addThread("Plan");
  const u = fake.addEntry(thread, null, { role: "user", content: "hi" });
  fake.addEntry(thread, u, { role: "assistant", content: [{ type: "text", text: "done" }] });
  const tab = `file:${ROOT}plan.md`;
  localStorage.setItem(tabsKey(fake.teamId, thread), JSON.stringify({ open: [tab], active: tab }));
  openApp(fake, thread);
  const user = userEvent.setup();
  const bar = await screen.findByRole("region", { name: "Shared folder Brand" });
  await user.click(await button("Raw"));
  return { user, bar, v: await view() };
}

describe("a member who can edit", () => {
  for (const here of [true, false]) {
    it(`saves straight to the folder ${here ? "in" : "not in"} their sandbox`, async () => {
      mounted = here;
      const { user, bar, v } = await open();
      expect(within(bar).getByRole("link", { name: "History" }).getAttribute("href")).toBe(
        `/me/folders/${folder.id}#history`,
      );
      type(v, "two\n");
      await user.click(await button("Save"));
      expect(await screen.findByText("Saved.")).toBeTruthy();
      expect(live(`${ROOT}plan.md`)).toBe("two\n");
      type(v, "three\n");
      await user.click(await button("Save"));
      await waitFor(() => expect(folder.versions).toHaveLength(2));
      expect(folder.versions).toMatchObject([
        [{ op: "put", path: "plan.md", base_sha256: await sha("one\n") }],
        [{ op: "put", path: "plan.md", base_sha256: await sha("two\n") }],
      ]);
      expect(fake.workspaceSaves).toEqual([]);
      // A later check finds the version just saved, not the list read before it.
      type(v, "four\n");
      act(() => void window.dispatchEvent(new Event("focus")));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole("alert")).toBeNull();
    });
  }

  it("is asked when someone else changed the file", async () => {
    const { user, v } = await open();
    type(v, "mine\n");
    fake.workspaceFiles.set(`${ROOT}plan.md`, enc("theirs\n"));
    await user.click(await button("Save"));
    const notice = within(await screen.findByRole("alert"));
    expect(live(`${ROOT}plan.md`)).toBe("theirs\n");
    await user.click(notice.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(live(`${ROOT}plan.md`)).toBe("mine\n"));
  });
});

it("a reader only reads, and is told why", async () => {
  change({ my_role: "reader" });
  const { bar, v } = await open();
  expect(bar.textContent).toContain("You can read this folder, not change it.");
  expect(v.state.readOnly).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

describe("the right to edit goes while the editor is open", () => {
  it.each([
    [
      "the member is no longer an editor",
      { my_role: "reader" },
      [403, "forbidden"],
      "You can no longer change these files.",
      /^You can read this folder, not change it\. Your changes are still here/,
    ],
    [
      "the folder was archived",
      { archived_at: "2027-01-01T00:00:00Z" },
      [409, "archived"],
      "These files are archived, so they can't change.",
      /^This folder is archived, so it can't change\. Your changes are still here/,
    ],
  ] as const)("%s: the text stays and can be kept with Save As", async (...row) => {
    const [, over, [status, code], message, note] = row;
    const { user, v } = await open();
    type(v, "mine\n");
    change(over);
    folder.refusals.push(Response.json({ code, message: "The server's words." }, { status }));
    await user.click(await button("Save"));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(await screen.findByText(note)).toBeTruthy();
    expect(live(`${ROOT}plan.md`)).toBe("one\n");
    const now = await view();
    expect(now.state.doc.toString()).toBe("mine\n");
    expect(now.state.readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    await user.click(await button("Save As"));
    const form = within(await screen.findByRole("dialog", { name: "Save as" }));
    await user.click(form.getByRole("button", { name: "Save copy" }));
    await waitFor(() => expect(live("plan.md")).toBe("mine\n"));
    expect(live(`${ROOT}plan.md`)).toBe("one\n");
  });
});
