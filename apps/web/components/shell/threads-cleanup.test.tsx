// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { DESKTOP_WIDTH, resizeWindow } from "../../lib/testing/viewport";
import { chooseNode, composer, openApp } from "../chat/testing";

/** KOBE-902: Clean up dormant threads in the Threads panel. */
let fake: FakeKaiju;
const WAIT = { timeout: 10_000 };
const LONG_AGO = "2020-01-01T10:00:00.000Z";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  resizeWindow(DESKTOP_WIDTH);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A thread idle since 2020, or active now. */
function thread(title: string, idle: boolean, extra: Record<string, unknown> = {}): string {
  const id = fake.addThread(title);
  Object.assign(fake.thread(id), {
    last_activity_at: idle ? LONG_AGO : new Date().toISOString(),
    ...extra,
  });
  return id;
}

async function openCleanup() {
  openApp(fake);
  await composer();
  const user = userEvent.setup();
  await user.click(
    within(screen.getByRole("complementary", { name: "Workspace Rail" })).getByRole("button", {
      name: "Threads panel",
    }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Threads" }, WAIT);
  const toggle = within(dialog).getByRole("button", { name: "Clean up" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await user.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const bar = within(await within(dialog).findByRole("region", { name: "Clean up threads" }));
  return { user, dialog: within(dialog), bar };
}

/** The bar's count line (a polite status). */
const count = (bar: ReturnType<typeof within>): HTMLElement =>
  bar.getByText(
    (_: string, el: Element | null) => el?.hasAttribute("data-kaiju-cleanup-count") ?? false,
  );

describe("Clean up dormant threads (KOBE-902)", () => {
  it("offers the periods; ticks and bolds the own idle threads, without pinned ones (ac-1; running ones: the server's)", async () => {
    thread("Old plan", true);
    thread("Old notes", true);
    thread("Fresh", false);
    thread("Pinned old", true, { pinned_at: "2026-10-01T10:00:00.000Z" });
    const { user, dialog, bar } = await openCleanup();
    for (const label of ["30 days", "90 days", "6 months", "1 year", "Custom"]) {
      expect(bar.getByRole("radio", { name: label })).toBeTruthy();
    }
    expect((bar.getByRole("radio", { name: "90 days" }) as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(count(bar).textContent).toBe("2 threads idle for 90 days"), WAIT);
    expect(fake.requests.some((r) => r.path.startsWith("/v1/threads/idle?idle_days=90"))).toBe(
      true,
    );

    // Each match: a ticked checkbox named for the thread, and a bold title.
    const box = await dialog.findByRole("checkbox", { name: "Move Old plan to Trash" }, WAIT);
    expect((box as HTMLInputElement).checked).toBe(true);
    const row = box.closest("[data-kaiju-cleanup]");
    expect(row?.getAttribute("data-kaiju-cleanup")).toBe("ticked");
    expect(
      within(row as HTMLElement).getByRole("button", { name: "Old plan" }).className,
    ).toContain("font-semibold");
    expect(dialog.queryByRole("checkbox", { name: "Move Fresh to Trash" })).toBeNull();
    expect(dialog.queryByRole("checkbox", { name: "Move Pinned old to Trash" })).toBeNull();

    // Unticking counts down; pinned ones come in with the toggle; a custom period reads again.
    await user.click(box);
    expect(count(bar).textContent).toBe("2 threads idle for 90 days, 1 ticked");
    expect(bar.getByRole("button", { name: "Move 1 to Trash" })).toBeTruthy();
    await user.click(bar.getByRole("checkbox", { name: "Include pinned threads" }));
    await waitFor(() => expect(count(bar).textContent).toBe("3 threads idle for 90 days"), WAIT);
    await user.click(bar.getByRole("radio", { name: "Custom" }));
    expect(count(bar).textContent).toBe("Type a number of days from 1 to 3650.");
    await user.type(bar.getByRole("spinbutton", { name: "days" }), "4000");
    expect(count(bar).textContent).toBe("Type a number of days from 1 to 3650.");
    await user.clear(bar.getByRole("spinbutton", { name: "days" }));
    await user.type(bar.getByRole("spinbutton", { name: "days" }), "45");
    await waitFor(() => expect(count(bar).textContent).toBe("3 threads idle for 45 days"), WAIT);

    // Done closes the bar and the ticks go.
    await user.click(bar.getByRole("button", { name: "Done" }));
    expect(dialog.queryByRole("region", { name: "Clean up threads" })).toBeNull();
    expect(dialog.queryByRole("checkbox", { name: "Move Old plan to Trash" })).toBeNull();
  });

  it("Show only these lists the matches and back, keeping the ticks (ac-2)", async () => {
    thread("Old plan", true);
    thread("Old notes", true);
    thread("Fresh", false);
    const { user, dialog, bar } = await openCleanup();
    await waitFor(() => expect(count(bar).textContent).toBe("2 threads idle for 90 days"), WAIT);
    await user.click(
      await dialog.findByRole("checkbox", { name: "Move Old notes to Trash" }, WAIT),
    );
    const only = bar.getByRole("button", { name: "Show only these" });
    await user.click(only);
    expect(only.getAttribute("aria-pressed")).toBe("true");
    const list = within(dialog.getByRole("list", { name: "Idle threads" }));
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    expect(dialog.queryByRole("button", { name: "Fresh" })).toBeNull();
    expect(
      (list.getByRole("checkbox", { name: "Move Old notes to Trash" }) as HTMLInputElement).checked,
    ).toBe(false);
    expect(
      (list.getByRole("checkbox", { name: "Move Old plan to Trash" }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(only);
    expect(only.getAttribute("aria-pressed")).toBe("false");
    expect(await dialog.findByRole("button", { name: "Fresh" }, WAIT)).toBeTruthy();
    expect(
      (dialog.getByRole("checkbox", { name: "Move Old notes to Trash" }) as HTMLInputElement)
        .checked,
    ).toBe(false);
  });

  it("Move N to Trash asks once and moves only the ticked threads; Cancel changes nothing (ac-3)", async () => {
    const plan = thread("Old plan", true);
    const notes = thread("Old notes", true);
    const fresh = thread("Fresh", false);
    const { user, dialog, bar } = await openCleanup();
    await waitFor(() => expect(count(bar).textContent).toBe("2 threads idle for 90 days"), WAIT);
    await user.click(
      await dialog.findByRole("checkbox", { name: "Move Old notes to Trash" }, WAIT),
    );

    const confirm = vi.fn().mockReturnValueOnce(false);
    vi.stubGlobal("confirm", confirm);
    await user.click(bar.getByRole("button", { name: "Move 1 to Trash" }));
    expect(confirm).toHaveBeenCalledWith(
      "Move 1 conversation to Trash? You can restore them for 30 days.",
    );
    expect(fake.requests.some((r) => r.method === "POST" && r.path === "/v1/threads/trash")).toBe(
      false,
    );
    expect(fake.thread(plan).deleted_at).toBeNull();

    confirm.mockReturnValueOnce(true);
    await user.click(bar.getByRole("button", { name: "Move 1 to Trash" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(fake.thread(plan).deleted_at).not.toBeNull(), WAIT);
    const posted = fake.requests.filter(
      (r) => r.method === "POST" && r.path === "/v1/threads/trash",
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toEqual({ thread_ids: [plan] });
    expect(fake.thread(notes).deleted_at).toBeNull();
    expect(fake.thread(fresh).deleted_at).toBeNull();
    await waitFor(
      () =>
        expect(document.querySelector("[data-kaiju-rail-status]")?.textContent).toBe(
          "Moved 1 conversation to Trash.",
        ),
      WAIT,
    );
    // The list reads again: the thread is in Deleted, the count is what is left.
    await waitFor(() => expect(count(bar).textContent).toBe("1 thread idle for 90 days"), WAIT);
    await waitFor(
      () => expect(dialog.queryByRole("button", { name: "Old plan" })).toBeNull(),
      WAIT,
    );
  });

  it("works in Archived and never in Deleted", async () => {
    thread("Old archived", true, { archived_at: "2026-10-01T10:00:00.000Z" });
    thread("Old current", true);
    const { user, dialog, bar } = await openCleanup();
    await waitFor(() => expect(count(bar).textContent).toBe("1 thread idle for 90 days"), WAIT);
    await chooseNode("Archived");
    await waitFor(() => expect(count(bar).textContent).toBe("1 thread idle for 90 days"), WAIT);
    expect(
      await dialog.findByRole("checkbox", { name: "Move Old archived to Trash" }, WAIT),
    ).toBeTruthy();
    expect(bar.queryByRole("checkbox", { name: "Include pinned threads" })).toBeNull();
    await chooseNode("Deleted");
    await waitFor(() =>
      expect(count(bar).textContent).toBe(
        "Threads in Trash are not cleaned up here. Choose Current, Archived or a folder.",
      ),
    );
    expect(
      (bar.getByRole("button", { name: "Move 0 to Trash" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    void user;
  });
});
