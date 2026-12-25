// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAKEHOUSE_DRAG_TYPE } from "../../lib/apps/lakehouse-drop";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { ChatApp } from "./chat-app";
import {
  COMPOSER_OPENING_DROP_REFUSED,
  COMPOSER_OPENING_MENTION_REFUSED,
  COMPOSER_OPENING_NOTE,
} from "./composer-opening";
import { openRowMenu } from "./testing";
import { THREAD_NOT_FOUND_NOTICE } from "./thread-not-found-notice";

/**
 * KOBE-866: a thread opened by its address (`/?thread=<id>`). Until assistant-ui switches the
 * runtime to it, the runtime shows a new conversation; the composer must not take anything for
 * that new conversation in the meantime. It shows that the conversation is opening and takes
 * nothing (no text, no model choice, no drop), then works on the thread once it is open; the
 * new-conversation draft stays empty throughout.
 */
let fake: FakeKaiju;
let release: () => void;
let held: Promise<void>;

const REPORT = {
  name: "report.csv",
  path: "report.csv",
  type: "file",
  size_bytes: 2048,
  mtime: "2026-10-01T10:00:00.000Z",
  source: "synced",
  owner: "sandbox",
  area: "workspace",
};

/**
 * Every thread read waits for `release()`: the thread stays "opening" as on a slow link. The
 * Files tree (one file) answers at once, so its rows can be dragged and mentioned meanwhile.
 */
const fetchFn: typeof fetch = async (input, init = {}) => {
  const url = String(input);
  const method = init.method ?? "GET";
  if (method === "GET" && url.startsWith("/v1/threads")) await held;
  if (url.startsWith("/v1/workspace/") && !url.startsWith("/v1/workspace/files/search")) {
    const key = `${method} ${url.split("?")[0]}`;
    if (key === "POST /v1/workspace/wake")
      return Response.json({ status: "ready" }, { status: 202 });
    if (key === "GET /v1/workspace/files") {
      const path = new URL(url, "http://x").searchParams.get("path") ?? "";
      return Response.json({ path, entries: path === "" ? [REPORT] : [] });
    }
    return new Response(null, { status: 500 });
  }
  return fake.fetch(input, init);
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  held = new Promise((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  release();
  cleanup();
  vi.unstubAllGlobals();
});

function mount(threadId: string) {
  window.history.replaceState(null, "", `/?thread=${threadId}`);
  return render(<ChatApp fetchFn={fetchFn} eventSource={fake.eventSource} />);
}

const message = () => screen.findByLabelText("Message") as Promise<HTMLTextAreaElement>;
/** The composer's box: the panel once usable, the opening box before. */
const box = (input: HTMLElement) =>
  input.closest<HTMLElement>("[data-kaiju-composer-panel], [data-kaiju-composer-opening]") ?? input;
const itemChips = () =>
  screen
    .queryByRole("list", { name: "Items sent with your next message" })
    ?.querySelectorAll("li button[aria-label]") ?? [];
const mentionChips = () =>
  screen.queryByRole("list", { name: "Mentioned files" })?.querySelectorAll("li") ?? [];
const modelPicker = () => screen.queryByRole("combobox", { name: "Model for this conversation" });

function lakehouseItem() {
  const data: Record<string, string> = {
    "text/plain": "`mlb.lahman.batting`",
    [LAKEHOUSE_DRAG_TYPE]: JSON.stringify({
      kind: "table",
      catalog: "mlb",
      namespace: "lahman",
      name: "batting",
      identifier: "mlb.lahman.batting",
      uri: "catalyst://lakehouse/mlb/lahman/batting",
    }),
  };
  return {
    types: Object.keys(data),
    getData: (t: string) => data[t] ?? "",
    setData: () => undefined,
    effectAllowed: "copy",
    dropEffect: "none",
    files: [],
    items: [],
  };
}

/** Opens "Work" by its address and stops while it is still opening; the composer then. */
async function opening(): Promise<HTMLTextAreaElement> {
  mount(fake.addThread("Work"));
  const input = await message();
  expect(screen.queryByRole("heading", { level: 2, name: "Work" })).toBeNull();
  return input;
}

async function open(): Promise<HTMLTextAreaElement> {
  release();
  await screen.findByRole("heading", { level: 2, name: "Work" });
  return waitFor(async () => {
    const input = await message();
    expect(input.disabled).toBe(false);
    return input;
  });
}

/** The new-conversation draft, after the thread opened: nothing typed, dropped or picked. */
async function expectNewConversationUntouched() {
  const [newChat] = await screen.findAllByRole("button", { name: "New conversation" });
  await userEvent.setup().click(must(newChat));
  await waitFor(() => expect(screen.queryByRole("heading", { level: 2, name: "Work" })).toBeNull());
  const input = await message();
  expect(input.value).toBe("");
  expect(itemChips()).toHaveLength(0);
  expect(mentionChips()).toHaveLength(0);
}

describe("composer of a thread opened by its address (KOBE-866)", () => {
  it("shows the conversation is opening, takes no text, and has no model picker", async () => {
    const user = userEvent.setup();
    const input = await opening();
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe(COMPOSER_OPENING_NOTE);
    // The message list is busy, not the box, whose status must stay announced (review N2).
    expect(
      document.querySelector('[data-kaiju-scroll="messages"]')?.getAttribute("aria-busy"),
    ).toBe("true");
    expect(box(input).hasAttribute("aria-busy")).toBe(false);
    expect(modelPicker()).toBeNull();
    await user.type(input, "lost words");
    expect(input.value).toBe("");

    const ready = await open();
    expect(ready.value).toBe("");
    await expectNewConversationUntouched();
  });

  it("refuses a chip dropped before the thread opens, with a note; neither draft holds it", async () => {
    const input = await opening();
    const dt = lakehouseItem();
    const overDefault = fireEvent.dragOver(box(input), { dataTransfer: dt });
    const dropDefault = fireEvent.drop(box(input), { dataTransfer: dt });
    // Taken (so the browser inserts no text and opens no file), and refused visibly.
    expect(overDefault).toBe(false);
    expect(dropDefault).toBe(false);
    expect(await within(box(input)).findByText(COMPOSER_OPENING_DROP_REFUSED)).toBeTruthy();
    expect(itemChips()).toHaveLength(0);

    await open();
    expect(itemChips()).toHaveLength(0);
    await expectNewConversationUntouched();
  });

  it("refuses a Files row dragged or mentioned before the thread opens, with a note", async () => {
    const user = userEvent.setup();
    const input = await opening();
    const files = await screen.findByRole("group", { name: "Workspace Rail sections" });
    const row = await within(files).findByRole("treeitem", { name: "report.csv" });
    const data = new Map<string, string>();
    const dt = {
      get types() {
        return [...data.keys()];
      },
      setData: (t: string, v: string) => data.set(t, v),
      getData: (t: string) => data.get(t) ?? "",
      effectAllowed: "all",
      dropEffect: "none",
      files: [],
      items: [],
    };
    fireEvent.dragStart(row, { dataTransfer: dt });
    fireEvent.dragOver(box(input), { dataTransfer: dt });
    fireEvent.drop(box(input), { dataTransfer: dt });
    fireEvent.dragEnd(row, { dataTransfer: dt });
    expect(await within(box(input)).findByText(COMPOSER_OPENING_DROP_REFUSED)).toBeTruthy();

    const menu = await openRowMenu("Actions for report.csv");
    await user.click(within(menu).getByRole("menuitem", { name: "Mention in message" }));
    expect(await within(files).findByText(COMPOSER_OPENING_MENTION_REFUSED)).toBeTruthy();
    expect(mentionChips()).toHaveLength(0);

    await open();
    expect(mentionChips()).toHaveLength(0);
    await expectNewConversationUntouched();
  });

  it("a thread not found gives a new conversation with a notice, not the error (KOBE-933)", async () => {
    window.history.replaceState(null, "", "/?thread=00000000-0000-4000-8000-00009999aaaa");
    render(<ChatApp fetchFn={fetchFn} eventSource={fake.eventSource} />);
    release();
    expect(await screen.findByText(THREAD_NOT_FOUND_NOTICE)).toBeTruthy();
    await waitFor(async () => expect((await message()).disabled).toBe(false));
    expect(screen.queryByText("No thread with that id.")).toBeNull();
    // The address no longer names it: a reload or a send does not ask for it again.
    expect(window.location.search).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss conversation not found notice" }));
    expect(screen.queryByText(THREAD_NOT_FOUND_NOTICE)).toBeNull();
  });

  it("a thread that fails to load for another reason stays in the address (KOBE-933)", async () => {
    const id = "00000000-0000-4000-8000-00009999aaab";
    window.history.replaceState(null, "", `/?thread=${id}`);
    const failing: typeof fetch = async (input, init) =>
      String(input).startsWith(`/v1/threads/${id}`)
        ? new Response(null, { status: 503 })
        : fetchFn(input, init);
    render(<ChatApp fetchFn={failing} eventSource={fake.eventSource} />);
    release();
    expect((await screen.findAllByRole("button", { name: /try again/i }))[0]).toBeTruthy();
    expect(window.location.search).toBe(`?thread=${id}`);
    expect(screen.queryByText(THREAD_NOT_FOUND_NOTICE)).toBeNull();
  });
});
