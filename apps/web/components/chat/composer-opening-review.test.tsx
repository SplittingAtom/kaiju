// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { must } from "../../lib/testing/must";
import { ChatApp } from "./chat-app";
import { COMPOSER_OPENING_NOTE, OPENING_SLOW_MS } from "./composer-opening";
import { pressModShift } from "./testing";

/**
 * KOBE-866 review (H1, H2, M1, L1, L3): leaving a thread that is still opening gives a usable new
 * conversation; the new conversation's welcome is not offered while it stands in for the thread;
 * a network error keeps the composer locked with Try again; a request that never answers says so.
 */
let fake: FakeKaiju;
let release: () => void;
let held: Promise<void>;
/** A thread kept off the list pages, so opening it reads its summary on its own. */
let unlisted: string | null;
/** Summary reads of `unlisted` that fail as a network error before one answers. */
let failSummary: number;

const fetchFn: typeof fetch = async (input, init = {}) => {
  const url = String(input);
  const method = init.method ?? "GET";
  if (method === "GET" && url.startsWith("/v1/threads")) await held;
  const path = url.split("?")[0];
  if (unlisted !== null && method === "GET" && path === `/v1/threads/${unlisted}`) {
    if (failSummary > 0) {
      failSummary -= 1;
      throw new TypeError("Failed to fetch");
    }
  }
  const res = await fake.fetch(input, init);
  if (unlisted !== null && method === "GET" && path === "/v1/threads") {
    const body = (await res.json()) as { threads: { thread_id: string }[] };
    return Response.json({
      ...body,
      threads: body.threads.filter((t) => t.thread_id !== unlisted),
    });
  }
  return res;
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fake = new FakeKaiju();
  unlisted = null;
  failSummary = 0;
  held = new Promise((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  release();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(threadId: string) {
  window.history.replaceState(null, "", `/?thread=${threadId}`);
  return render(<ChatApp fetchFn={fetchFn} eventSource={fake.eventSource} />);
}

const message = () => screen.findByLabelText("Message") as Promise<HTMLTextAreaElement>;
const openingBox = () => document.querySelector<HTMLElement>("[data-kaiju-composer-opening]");
const addressThread = () => new URLSearchParams(window.location.search).get("thread");

async function opening(): Promise<string> {
  const t = fake.addThread("Work");
  mount(t);
  await message();
  expect(openingBox()).not.toBeNull();
  return t;
}

/** A usable composer for a new conversation that stays one ("Work" never takes its place). */
async function expectUsableNewConversation() {
  await waitFor(async () => expect((await message()).disabled).toBe(false));
  expect(openingBox()).toBeNull();
  expect(addressThread()).toBeNull();
  // The focus comes to the new conversation's composer, as New conversation does (review N3).
  await waitFor(async () => expect(document.activeElement).toBe(await message()));
  release();
  await new Promise((r) => setTimeout(r, 300));
  expect(screen.queryByRole("heading", { level: 2, name: "Work" })).toBeNull();
  const input = await message();
  expect(input.disabled).toBe(false);
  await userEvent.setup().type(input, "fresh");
  expect(input.value).toBe("fresh");
}

describe("leaving a thread that is still opening (H1)", () => {
  it("New conversation in the rail cancels it", async () => {
    await opening();
    const [newChat] = await screen.findAllByRole("button", { name: "New conversation" });
    await userEvent.setup().click(must(newChat));
    await expectUsableNewConversation();
  });

  it("the New conversation shortcut cancels it", async () => {
    await opening();
    act(() => {
      pressModShift("o");
    });
    await expectUsableNewConversation();
  });

  it("Start a new conversation in the opening box cancels it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await opening();
    act(() => {
      vi.advanceTimersByTime(OPENING_SLOW_MS);
    });
    const box = must(openingBox());
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(within(box).getByRole("button", { name: "Start a new conversation" }));
    vi.useRealTimers();
    await expectUsableNewConversation();
  });

  it("Back to the new conversation cancels it", async () => {
    window.history.replaceState(null, "", "/");
    const t = fake.addThread("Work");
    render(<ChatApp fetchFn={fetchFn} eventSource={fake.eventSource} />);
    await message();
    act(() => {
      window.history.pushState(null, "", `/?thread=${t}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(openingBox()).not.toBeNull());
    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(addressThread()).toBeNull());
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expectUsableNewConversation();
  });
});

describe("the stand-in new conversation while a thread opens (H2, L1)", () => {
  it("offers no starter suggestions and no Add to a project; the opening is announced", async () => {
    await opening();
    expect(screen.queryByText("Analyse a spreadsheet")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to a project" })).toBeNull();
    const status = within(must(openingBox())).getByRole("status");
    expect(status.textContent).toContain(COMPOSER_OPENING_NOTE);
    expect(
      must(document.querySelector('[data-kaiju-scroll="messages"]')).getAttribute("aria-busy"),
    ).toBe("true");

    release();
    await screen.findByRole("heading", { level: 2, name: "Work" });
    expect(
      document.querySelector('[data-kaiju-scroll="messages"]')?.getAttribute("aria-busy"),
    ).toBe(null);
  });
});

describe("a thread that cannot be read right now (M1)", () => {
  it("keeps the composer locked, shows the error and Try again, which opens it", async () => {
    const t = fake.addThread("Work");
    unlisted = t;
    // Both tries fail: a GET without an answer is tried once more before it shows (KOBE-1155).
    failSummary = 2;
    mount(t);
    release();
    const box = await waitFor(() => {
      const b = must(openingBox());
      expect(within(b).getByRole("button", { name: "Try again" })).toBeTruthy();
      return b;
    });
    expect(box.textContent).toMatch(/unreachable/i);
    expect((await message()).disabled).toBe(true);

    // Try again reads the thread again itself (review N4): no synthetic `online` event.
    const online = vi.fn();
    window.addEventListener("online", online);
    const reads = () =>
      fake.requests.filter(
        (r) => r.method === "GET" && r.path.split("?")[0] === `/v1/threads/${t}`,
      );
    const before = reads().length;
    await userEvent.setup().click(within(box).getByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { level: 2, name: "Work" });
    await waitFor(async () => expect((await message()).disabled).toBe(false));
    window.removeEventListener("online", online);
    expect(online).not.toHaveBeenCalled();
    expect(reads().length).toBeGreaterThan(before);
  });
});

describe("a request that never answers (L3)", () => {
  it("says the conversation is still opening, with Reload and Start a new conversation", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await opening();
    expect(screen.queryByText(/still opening/i)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(OPENING_SLOW_MS);
    });
    const box = must(openingBox());
    expect(within(box).getByText(/still opening/i)).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Start a new conversation" })).toBeTruthy();
    expect((await message()).disabled).toBe(true);
  });
});
