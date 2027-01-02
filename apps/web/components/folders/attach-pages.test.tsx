// @vitest-environment happy-dom
/**
 * Attaching on the pages (KOBE-1209, ac-1, ac-3; Shared Folders AT1, AT9): a project's shared
 * folders, and a folder's Attach to new conversations.
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../lib/projects/api";
import { announceWorkspaceFeed } from "../../lib/files/page-events";
import type { WorkspaceEventFeed, WorkspaceMoved } from "../../lib/files/workspace-events";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import {
  answerConfirm,
  forbidNativeConfirm,
  renderTeam,
  stubApi,
  summary,
  type RecordedCall,
} from "../admin/testing";
import { ProjectFolders } from "../projects/project-folders";
import { AttachToNew } from "./attach-to-new";

const project = { id: "p-1", teamId: "t-1", name: "Launch", archivedAt: null } as Project;
const folder = (over: Partial<Project> = {}) =>
  ({
    id: "f-1",
    teamId: "t-1",
    name: "Brand",
    kind: "folder",
    archivedAt: null,
    ...over,
  }) as Project;
const attached = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: name.toLowerCase(),
  name,
  description: "",
  archived_at: null,
  sources: ["project"],
  ...over,
});
const list = (...folders: unknown[]) => [200, { folders, limit: 10 }] as const;
const wire = (id: string, name: string) => ({ id, name, kind: "folder", archived_at: null });
const FOLDERS = "GET /v1/projects/p-1/folders";
const MARK = "/v1/projects/f-1/attach-to-new";
const changes = (calls: readonly RecordedCall[]) => calls.filter((c) => c.method !== "GET");

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a project's shared folders", () => {
  it("lets an editor attach one and detach another, and keeps the focus", async () => {
    const calls = stubApi({
      [FOLDERS]: [
        list(attached("f-1", "Brand")),
        list(attached("f-1", "Brand"), attached("f-2", "Legal")),
        list(attached("f-2", "Legal")),
      ],
      "GET /v1/projects?kind=folder": [
        200,
        { projects: [wire("f-1", "Brand"), wire("f-2", "Legal")] },
      ],
      "PUT /v1/projects/p-1/folders/f-2": list(),
      "DELETE /v1/projects/p-1/folders/f-1": list(),
    });
    const { container } = renderTeam(<ProjectFolders project={project} canEdit />);
    const user = userEvent.setup();
    await screen.findByRole("link", { name: "Brand" });
    await user.click(screen.getByRole("button", { name: "Attach a folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Attach a shared folder" });
    const choice = await within(dialog).findByLabelText(/Shared folder/);
    expect(within(choice).queryByRole("option", { name: "Brand" })).toBeNull();
    await user.selectOptions(choice, "Legal");
    await user.click(within(dialog).getByRole("button", { name: "Attach" }));
    await screen.findByRole("link", { name: "Legal" });
    expect(await screen.findByText("Attached Legal.")).toBeTruthy();
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole("button", { name: "Detach Brand" }));
    await answerConfirm("Detach Brand from this project?", "Detach");
    await waitFor(() => expect(screen.queryByRole("link", { name: "Brand" })).toBeNull());
    expect(screen.getByRole("button", { name: "Detach Legal" })).toBe(document.activeElement);
    expect(summary(calls)).toContain("DELETE /v1/projects/p-1/folders/f-1");
  });

  it("says why one was refused, in the panel", async () => {
    stubApi({
      [FOLDERS]: list(),
      "GET /v1/projects?kind=folder": [200, { projects: [wire("f-2", "Legal")] }],
      "PUT /v1/projects/p-1/folders/f-2": [
        409,
        { code: "folder_archived", message: "The folder is archived: it stays where it is." },
      ],
    });
    renderTeam(<ProjectFolders project={project} canEdit />);
    const user = userEvent.setup();
    await user.click(must((await screen.findAllByRole("button", { name: "Attach a folder" }))[0]));
    const dialog = await screen.findByRole("dialog", { name: "Attach a shared folder" });
    await user.selectOptions(await within(dialog).findByLabelText(/Shared folder/), "Legal");
    await user.click(within(dialog).getByRole("button", { name: "Attach" }));
    expect(await within(dialog).findByText(/can't be attached anywhere new/)).toBeTruthy();
  });

  it("shows a reader the list without the controls, and follows other people's changes", async () => {
    stubApi({
      [FOLDERS]: [
        list(attached("f-1", "Brand", { archived_at: "2026-10-02T10:00:00Z" })),
        list(attached("f-2", "Legal")),
      ],
    });
    let heard: ((moved: WorkspaceMoved) => void) | undefined;
    const feed = {
      subscribe: (listener: (moved: WorkspaceMoved) => void) => {
        heard = listener;
        return () => (heard = undefined);
      },
    } as unknown as WorkspaceEventFeed;
    const { unmount } = renderTeam(<ProjectFolders project={project} canEdit={false} />);
    await screen.findByText("(archived)", { exact: false });
    expect(screen.queryByRole("button")).toBeNull();
    // The chat's feed may come after the page.
    const gone = announceWorkspaceFeed("t-1", feed);
    act(() => heard?.({ files: false, projects: true, folders: true }));
    await screen.findByRole("link", { name: "Legal" });
    unmount();
    expect(heard).toBeUndefined();
    gone();
  });
});

describe("Attach to new conversations", () => {
  const mount = (over: Partial<Project> = {}, canManage = true) => {
    const onChanged = vi.fn();
    renderTeam(<AttachToNew folder={folder(over)} canManage={canManage} onChanged={onChanged} />);
    return onChanged;
  };
  const ask = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach to new conversations…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Attach Brand to new conversations?",
    });
    return { user, dialog };
  };
  const limit = (...folders: readonly (readonly [string, boolean])[]) =>
    [
      409,
      {
        code: "marked_folder_limit",
        message: "At most 5.",
        limit: 5,
        folders: folders.map(([name, can_replace]) => ({
          id: `id-${name}`,
          name,
          size_bytes: 2048,
          can_replace,
        })),
      },
    ] as const;

  it("says it reaches everyone, and marks the folder", async () => {
    const calls = stubApi({ [`PUT ${MARK}`]: [200, {}] });
    const onChanged = mount();
    const { user, dialog } = await ask();
    expect(dialog.textContent).toContain("This reaches everyone");
    expect(dialog.textContent).toContain("schedules don't change");
    expect(dialog.textContent).toContain("only attach a folder whose editors you trust");
    await expectNoAxeViolations(dialog);
    await user.click(within(dialog).getByRole("button", { name: "Attach to new conversations" }));
    expect(await screen.findByText("Every new conversation now gets this folder.")).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(must(changes(calls)[0]).body).toBe("{}");
    await waitFor(() => expect(screen.getByRole("button")).toBe(document.activeElement));
  });

  it("asks which to replace at the sixth, offering only what the member may replace", async () => {
    const calls = stubApi({
      [`PUT ${MARK}`]: [limit(["Legal", true], ["Sales", false], ["Travel", true]), [200, {}]],
    });
    mount();
    const { user, dialog } = await ask();
    await user.click(within(dialog).getByRole("button", { name: "Attach to new conversations" }));
    const first = await within(dialog).findByRole("radio", { name: /Legal/ });
    await waitFor(() => expect(first).toBe(document.activeElement));
    expect(within(dialog).getAllByRole("radio")).toHaveLength(2);
    expect(dialog.textContent).toContain("You can replace the ones you own");
    const replace = within(dialog).getByRole("button", { name: "Replace" }) as HTMLButtonElement;
    expect(replace.disabled).toBe(true);
    await user.click(within(dialog).getByRole("radio", { name: /Travel/ }));
    await user.click(replace);
    expect(await screen.findByText(/in place of Travel\./)).toBeTruthy();
    expect(JSON.parse(String(must(changes(calls).at(-1)).body))).toEqual({ replace: "id-Travel" });
  });

  it("sends a member with nothing to replace to an admin", async () => {
    stubApi({ [`PUT ${MARK}`]: limit(["Legal", false]) });
    mount();
    const { user, dialog } = await ask();
    await user.click(within(dialog).getByRole("button", { name: "Attach to new conversations" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Ask a workspace admin to replace one.",
    );
    expect(within(dialog).queryByRole("radio")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows hidden characters in the names of the dialog", async () => {
    stubApi({ [`PUT ${MARK}`]: [limit(["Le\u200bgal", true])] });
    mount({ name: "Br\u202eand" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Attach to new conversations…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Attach Br\\u202eand to new conversations?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Attach to new conversations" }));
    expect(await within(dialog).findByLabelText(/^Le\\u200bgal/)).toBeTruthy();
  });

  it("says a folder is too large in the dialog", async () => {
    const message = "Shared folders that attach to new conversations can hold 2.0 GiB together.";
    stubApi({ [`PUT ${MARK}`]: [409, { code: "marked_folder_size", message }] });
    mount();
    const { user, dialog } = await ask();
    await user.click(within(dialog).getByRole("button", { name: "Attach to new conversations" }));
    expect(await within(dialog).findByText(message)).toBeTruthy();
  });

  it("takes the mark off, and shows others only the state", async () => {
    const calls = stubApi({ [`DELETE ${MARK}`]: [200, {}] });
    mount({ attachToNew: true });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Stop attaching to new conversations" }));
    expect(await screen.findByText(/Those that have it keep it/)).toBeTruthy();
    expect(summary(changes(calls))).toEqual([`DELETE ${MARK}`]);
    cleanup();
    mount({ attachToNew: true }, false);
    expect(screen.getByText(/Every new conversation in this workspace gets/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the size beside the limit, and reads it again after a change (KOBE-1210)", async () => {
    const GiB = 1024 ** 3;
    const room = (marked: boolean, marked_bytes: number) =>
      [200, { marked, size_bytes: GiB / 2, marked_bytes, limit_bytes: 2 * GiB }] as const;
    stubApi({
      [`GET ${MARK}`]: [room(false, GiB), room(true, 1.5 * GiB)],
      [`PUT ${MARK}`]: [200, {}],
    });
    mount();
    const text = await screen.findByText(/hold 1 GB together; the limit is 2 GB/);
    expect(text.textContent).toContain("This one would add 512 MB.");
    const { user, dialog } = await ask();
    await user.click(within(dialog).getByRole("button", { name: "Attach to new conversations" }));
    expect((await screen.findByText(/hold 1\.5 GB together/)).textContent).toContain(
      "This one holds 512 MB.",
    );
  });
});
