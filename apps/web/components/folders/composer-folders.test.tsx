// @vitest-environment happy-dom
/**
 * Shared folders beside the composer (KOBE-1209, ac-1; Shared Folders AT2, AT9): before the first
 * message and during the conversation, for its owner; who can't attach sees what is attached.
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { must } from "../../lib/testing/must";
import { chatRequests, openApp } from "../chat/testing";

let fake: FakeKaiju;
let brand: string;
let legal: string;

const mark = (id: string) => {
  must(fake.projects.find((p) => p["id"] === id))["attach_to_new"] = true;
};
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  brand = fake.addSharedFolder("Brand").id;
  legal = fake.addSharedFolder("Legal").id;
  vi.stubGlobal("fetch", fake.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (name: string | RegExp = /^Shared folders/) => screen.findByRole("button", { name });
const box = async (name: string) =>
  (await screen.findByRole("checkbox", { name })) as HTMLInputElement;
const chips = () => screen.findByRole("list", { name: "Shared folders" });
const send = async (user: ReturnType<typeof userEvent.setup>, text = "Plan") =>
  user.type(await screen.findByLabelText("Message"), `${text}{Enter}`);
const only = () => must([...fake.threads.values()][0]);
const posted = () => chatRequests(fake, "POST").filter((r) => r.path.endsWith("/messages"));

describe("before the first message", () => {
  it("attaches the ticked folders when the conversation is created", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.click(await button("Shared folders"));
    await user.click(await box("Legal"));
    expect(await screen.findByText("Attached Legal.")).toBeTruthy();
    expect((await box("Legal")).checked).toBe(true);
    await expectNoAxeViolations(document.body);
    await user.keyboard("{Escape}");
    expect(await button("Shared folders, 1 attached")).toBe(document.activeElement);
    expect(within(await chips()).getByText("Legal")).toBeTruthy();
    await send(user);
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect([...must(fake.attached.byThread.get(only().thread_id)).keys()]).toEqual([legal]);
    await waitFor(() => expect(screen.queryByRole("list", { name: "Shared folders" })).toBeNull());
    expect(await button("Shared folders, 1 attached")).toBeTruthy();
  });

  it("shows the folders every new conversation gets; one taken off is off before the message", async () => {
    mark(brand);
    mark(legal);
    openApp(fake);
    const user = userEvent.setup();
    expect(within(await chips()).getAllByRole("listitem")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Take Brand off this conversation" }));
    expect(screen.getByLabelText("Message")).toBe(document.activeElement);
    await send(user);
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect([...must(fake.attached.byThread.get(only().thread_id)).keys()]).toEqual([legal]);
    // Created without it: no moment in which the conversation exists with the folder.
    expect(fake.requests.filter((r) => r.path.includes("/folders/"))).toEqual([]);
  });

  it("says why a folder stopped the conversation, and the draft keeps it", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.click(await button());
    await user.click(await box("Legal"));
    await user.keyboard("{Escape}");
    fake.attached.refuseNext = {
      status: 409,
      body: { code: "folder_archived", message: "Archived." },
    };
    await send(user);
    expect(
      await screen.findByText(
        "A shared folder you attached is archived. Take it off to start this conversation.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Take Legal off this conversation" }));
    await waitFor(() => expect(screen.queryByText(/is archived/)).toBeNull());
  });

  it("shows the project's folders, which come off on the project's page", async () => {
    const alpha = fake.addProject("Alpha");
    fake.attached.attachToProject(alpha, brand);
    openApp(fake, undefined, undefined, `?project=${alpha}`);
    const user = userEvent.setup();
    expect(within(await chips()).getByText("project")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Take Brand off/ })).toBeNull();
    await user.click(await button());
    const held = await box("Brand");
    expect([held.checked, held.disabled]).toEqual([true, true]);
    expect(screen.getByText("From the project")).toBeTruthy();
  });

  it("shows hidden characters in a folder's name", async () => {
    mark(fake.addSharedFolder("Br\u202eand").id);
    fake.addSharedFolder("Le\u200bgal");
    openApp(fake);
    const user = userEvent.setup();
    expect(within(await chips()).getByText("Br\\u202eand")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Take Br\\u202eand off this conversation" }),
    ).toBeTruthy();
    await user.click(await button());
    await user.click(await box("Le\\u200bgal"));
    expect(await screen.findByText("Attached Le\\u200bgal.")).toBeTruthy();
  });

  it("starts the next new conversation without them", async () => {
    openApp(fake);
    const user = userEvent.setup();
    await user.click(await button());
    await user.click(await box("Legal"));
    await user.keyboard("{Escape}");
    await chips();
    await user.click(await screen.findByRole("button", { name: "New conversation" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Shared folders" })).toBeNull());
  });
});

describe("during the conversation", () => {
  it("attaches and takes off at once, by keyboard too", async () => {
    const t = fake.addThread("Budget");
    openApp(fake, t);
    const user = userEvent.setup();
    (await button("Shared folders")).focus();
    await user.keyboard("{Enter}");
    await waitFor(async () => expect(await box("Brand")).toBe(document.activeElement));
    await user.keyboard(" ");
    await waitFor(() => expect(fake.attached.byThread.get(t)?.has(brand)).toBe(true));
    expect(await screen.findByText("Attached Brand.")).toBeTruthy();
    expect(await box("Brand")).toBe(document.activeElement);
    await user.keyboard(" ");
    await waitFor(() => expect(fake.attached.byThread.get(t)?.has(brand)).toBe(false));
    expect(await screen.findByText("Took off Brand.")).toBeTruthy();
  });

  it("says why the agent can't read one, and a refusal", async () => {
    const t = fake.addThread("Budget");
    mark(brand);
    fake.attached.start(t, []);
    fake.attached.unavailable.set(brand, "marked_size");
    openApp(fake, t);
    const user = userEvent.setup();
    await user.click(await button("Shared folders, 1 attached"));
    expect(await screen.findByText(/Untick it, then tick it again/)).toBeTruthy();
    await user.click(await box("Brand"));
    await screen.findByText("Took off Brand.");
    await user.click(await box("Brand"));
    await screen.findByText("Attached Brand.");
    expect(screen.queryByText(/Untick it/)).toBeNull();
    fake.attached.refuseNext = {
      status: 409,
      body: { code: "folder_limit", message: "You have attached 20.", scope: "member", limit: 20 },
    };
    await user.click(await box("Legal"));
    expect((await screen.findByText("You have attached 20.")).getAttribute("role")).toBe("alert");
    expect((await box("Legal")).checked).toBe(false);
  });

  it("shows who only reads it what is attached, without the control", async () => {
    const t = fake.addThread("Budget");
    fake.thread(t).read_only = true;
    fake.attached.start(t, [brand, legal]);
    openApp(fake, t);
    expect(await screen.findByText("Shared folders: Brand, Legal")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Shared folders/ })).toBeNull();
  });

  it("labels an archived folder, and offers it nowhere new (KOBE-1210)", async () => {
    const old = fake.addSharedFolder("Old");
    must(fake.projects.find((p) => p["id"] === old.id))["archived_at"] = "2026-12-01T00:00:00Z";
    const has = fake.addThread("Budget");
    fake.attached.start(has, [old.id]);
    openApp(fake, has);
    const user = userEvent.setup();
    await user.click(await button("Shared folders, 1 attached"));
    const held = await box("Old");
    expect(document.getElementById(held.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Archived",
    );
    await user.click(held);
    await screen.findByText("Took off Old.");
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Old" })).toBeNull());
    cleanup();
    const alpha = fake.addProject("Alpha");
    fake.attached.attachToProject(alpha, old.id);
    openApp(fake, undefined, undefined, `?project=${alpha}`);
    expect(within(await chips()).getByText("archived")).toBeTruthy();
    cleanup();
    const read = fake.addThread("Plan");
    fake.thread(read).read_only = true;
    fake.attached.start(read, [old.id]);
    openApp(fake, read);
    expect(await screen.findByText("Shared folders: Old (archived)")).toBeTruthy();
  });

  it("follows an editor who attaches a folder to the project", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // no wait to spread the load
    const alpha = fake.addProject("Alpha");
    const t = fake.addThread("Budget");
    fake.thread(t).project_id = alpha;
    openApp(fake, t);
    await button("Shared folders");
    await waitFor(() => expect(fake.workspaceEvents.open).toBe(1));
    fake.attached.attachToProject(alpha, brand);
    const reads = () => fake.requests.filter((r) => r.path.endsWith("/folders")).length;
    const before = [reads(), fake.requests.length] as const;
    // A file saved in some project: the projects are read again, what is attached is not.
    act(() => fake.workspaceEvents.bump("projects"));
    await waitFor(() => expect(fake.requests.length).toBeGreaterThan(before[1]));
    expect(reads()).toBe(before[0]);
    act(() => fake.workspaceEvents.bump("folders"));
    expect(await button("Shared folders, 1 attached")).toBeTruthy();
  });
});
