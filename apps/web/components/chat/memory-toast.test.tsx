// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMORY_TOAST_FADE_MS,
  MEMORY_TOAST_VISIBLE_MS,
  onReviewChanged,
} from "../../lib/chat/memory-toast";
import type { Candidate, ReviewList } from "../../lib/memory/review-api";
import { toast as toasts } from "../../lib/ui/toast";
import { announcePassCompleted } from "../memory/review/arrival";
import { KaijuToaster } from "../shell/kaiju-toaster";
import { MemoryToast } from "./memory-toast";

/**
 * KOBE-900: the new-memory toast above the composer (ac-1), Review now's dialog (ac-2), and its
 * timing: 30 s visible, a 5 s fade, removal, hover/focus pauses, reduced motion (ac-3). A sonner
 * toast since KOBE-1115 (`lib/ui/toast.ts`, whose own tests cover holding and closing).
 */
const T = "00000000-0000-4000-8000-0000000000aa";
const PASS = "00000000-0000-4000-8000-0000000000p1";

function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    id: "c1",
    passId: PASS,
    statement: "Prefers metric units in every report",
    kind: "preference",
    destination: "user",
    scope: "user",
    allowedScopes: ["user", "portable", "team"],
    scopeLocked: false,
    saveAllMine: true,
    projectSpecific: false,
    source: "stated",
    operation: "add",
    target: null,
    confidence: 0.9,
    rationale: "said so",
    evidence: [],
    warnings: [],
    policyConflicts: [],
    nearDuplicates: [],
    expiresAt: "2026-12-19T00:00:00.000Z",
    ...over,
  };
}

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, status: 200, data });

function fakeApi(candidates: readonly Candidate[], canCurateWorkspace = true) {
  const list: ReviewList = { threadId: T, canCurateWorkspace, candidates, skillHints: [] };
  return {
    list: vi.fn(() => ok(list)),
    save: vi.fn((id: string) => ok({ candidateId: id, item: {} as never })),
    dismiss: vi.fn((id: string) => ok({ candidateId: id })),
    seen: vi.fn(() => ok({ read: 1 })),
  };
}

/** Sonner shows and removes toasts on later timers and frames: let them run. */
async function flush() {
  for (let i = 0; i < 6; i += 1) await act(async () => void vi.advanceTimersByTime(100));
}
async function advance(ms: number) {
  for (let left = ms; left > 0; left -= 100) {
    await act(async () => void vi.advanceTimersByTime(Math.min(100, left)));
  }
}
const toast = () => document.querySelector<HTMLElement>('[data-testid="kaiju-memory-toast"]');
/** The toaster's one polite region. */
const region = () => document.querySelector<HTMLElement>("section[aria-live]") as HTMLElement;

function show(ui: React.ReactElement) {
  const out = render(
    <>
      {ui}
      <KaijuToaster />
    </>,
  );
  return {
    rerender: (next: React.ReactElement) =>
      out.rerender(
        <>
          {next}
          <KaijuToaster />
        </>,
      ),
  };
}

async function passEnds(threadId = T, passId = PASS) {
  act(() => announcePassCompleted({ threadId, passId, candidates: 2 }));
  await flush();
}

function reducedMotion(on: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: on && q.includes("reduce"),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  reducedMotion(false);
});

afterEach(async () => {
  toasts.dismiss();
  await advance(500);
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the toast (ac-1)", () => {
  it("shows one toast per pass with the count, the first summary, Review now and Close", async () => {
    const api = fakeApi([
      candidate(),
      candidate({ id: "c2", statement: "Ships on Tuesdays" }),
      candidate({ id: "old", passId: "earlier", statement: "From an earlier pass" }),
    ]);
    show(<MemoryToast teamId="team" threadId={T} api={api} />);
    expect(toast()).toBeNull();
    await passEnds();
    const status = region();
    expect(status.textContent).toContain("2 new memories discovered");
    expect(status.textContent).toContain("Prefers metric units in every report");
    expect(status.textContent).not.toContain("From an earlier pass");
    expect(within(status).getByRole("button", { name: "Review now" })).toBeTruthy();
    expect(within(status).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("says one new memory in the singular", async () => {
    show(<MemoryToast teamId="team" threadId={T} api={fakeApi([candidate()])} />);
    await passEnds();
    expect(region().textContent).toContain("New memory discovered");
  });

  it("stays away for another thread and for a pass that found nothing new", async () => {
    const api = fakeApi([candidate({ passId: "earlier" })]);
    show(<MemoryToast teamId="team" threadId={T} api={api} />);
    await passEnds("00000000-0000-4000-8000-0000000000bb");
    expect(api.list).not.toHaveBeenCalled();
    await passEnds();
    expect(toast()).toBeNull();
  });

  it("goes when the member moves to another thread", async () => {
    const api = fakeApi([candidate()]);
    const { rerender } = show(<MemoryToast teamId="team" threadId={T} api={api} />);
    await passEnds();
    expect(toast()).not.toBeNull();
    rerender(
      <MemoryToast teamId="team" threadId="00000000-0000-4000-8000-0000000000bb" api={api} />,
    );
    await flush();
    expect(toast()).toBeNull();
  });

  it("Close and Escape remove it", async () => {
    show(<MemoryToast teamId="team" threadId={T} api={fakeApi([candidate()])} />);
    await passEnds();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await flush();
    expect(toast()).toBeNull();
    await passEnds(T, PASS);
    // A new announcement of a pass shows again; Escape inside closes it.
    const review = screen.getByRole("button", { name: "Review now" });
    act(() => review.focus());
    fireEvent.keyDown(review, { key: "Escape" });
    await flush();
    expect(toast()).toBeNull();
  });
});

describe("timing (ac-3)", () => {
  const card = () => toast()?.querySelector<HTMLElement>("[data-kaiju-toast]");

  it("is fully visible for 30 s, fades for 5 s, then is removed", async () => {
    show(<MemoryToast teamId="team" threadId={T} api={fakeApi([candidate()])} />);
    await passEnds();
    expect(card()?.hasAttribute("data-kaiju-toast-fading")).toBe(true);
    expect(card()?.style.getPropertyValue("--kaiju-toast-visible")).toBe(
      `${MEMORY_TOAST_VISIBLE_MS}ms`,
    );
    expect(card()?.style.getPropertyValue("--kaiju-toast-fade")).toBe(`${MEMORY_TOAST_FADE_MS}ms`);
    await advance(MEMORY_TOAST_VISIBLE_MS + MEMORY_TOAST_FADE_MS - 500);
    expect(toast()).not.toBeNull();
    await advance(1_000);
    expect(toast()).toBeNull();
    // The live region stays for the next announcement.
    expect(region()).toBeTruthy();
  });

  it("holds while hovered", async () => {
    show(<MemoryToast teamId="team" threadId={T} api={fakeApi([candidate()])} />);
    await passEnds();
    fireEvent.mouseEnter(card() as HTMLElement);
    await flush();
    expect(card()?.hasAttribute("data-kaiju-toast-fading")).toBe(false);
    await advance(60_000);
    expect(toast()).not.toBeNull();
  });

  it("is removed after 30 s without a fade under prefers-reduced-motion", async () => {
    reducedMotion(true);
    show(<MemoryToast teamId="team" threadId={T} api={fakeApi([candidate()])} />);
    await passEnds();
    expect(card()?.hasAttribute("data-kaiju-toast-fading")).toBe(false);
    await advance(MEMORY_TOAST_VISIBLE_MS - 500);
    expect(toast()).not.toBeNull();
    await advance(1_000);
    expect(toast()).toBeNull();
  });
});

describe("Review now (ac-2)", () => {
  it("opens the dialog over the chat, marks the bell notice seen, saves each choice", async () => {
    const api = fakeApi([
      candidate(),
      candidate({
        id: "c2",
        statement: "Ships on Tuesdays",
        kind: "fact",
        allowedScopes: ["user", "team"],
      }),
      candidate({ id: "c3", statement: "Likes tabs", allowedScopes: ["user", "portable"] }),
    ]);
    const changed = vi.fn();
    const off = onReviewChanged(changed);
    show(<MemoryToast teamId="team" threadId={T} api={api} />);
    await passEnds();
    fireEvent.click(screen.getByRole("button", { name: "Review now" }));
    await flush();
    expect(toast()).toBeNull();
    expect(api.seen).toHaveBeenCalledWith(T);
    const dialog = screen.getByRole("dialog", { name: "Review new memories" });

    // The first: edited, kept in all my workspaces.
    const text = within(dialog).getByLabelText("Text of memory 1");
    fireEvent.change(text, { target: { value: "Prefers metric units" } });
    const first = within(dialog).getByRole("radiogroup", { name: "Where to keep memory 1" });
    expect(
      within(first)
        .getAllByRole("radio")
        .map((r) => r.parentElement?.textContent),
    ).toEqual(["Only in this workspace", "All my workspaces", "Workspace memories", "Discard"]);
    fireEvent.click(within(first).getByRole("radio", { name: "All my workspaces" }));
    // The second: a fact, so no All my workspaces; to Workspace memories.
    const second = within(dialog).getByRole("radiogroup", { name: "Where to keep memory 2" });
    expect(within(second).queryByRole("radio", { name: "All my workspaces" })).toBeNull();
    fireEvent.click(within(second).getByRole("radio", { name: "Workspace memories" }));
    // The third: discarded.
    const third = within(dialog).getByRole("radiogroup", { name: "Where to keep memory 3" });
    fireEvent.click(within(third).getByRole("radio", { name: "Discard" }));

    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(api.save).toHaveBeenCalledWith("c1", {
      statement: "Prefers metric units",
      scope: "portable",
    });
    expect(api.save).toHaveBeenCalledWith("c2", { scope: "team" });
    expect(api.dismiss).toHaveBeenCalledWith("c3");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(changed).toHaveBeenCalledWith(T);
    expect(region().textContent).toContain("2 memories saved, 1 discarded.");
    off();
  });

  it("proposes Workspace memories for a member who doesn't curate", async () => {
    const api = fakeApi(
      [candidate({ scope: "team", kind: "fact", allowedScopes: ["team", "user"] })],
      false,
    );
    const proposalsApi = {
      propose: vi.fn(() => ok({ proposalId: "p", candidateId: "c1", expiresAt: "x" })),
    };
    show(<MemoryToast teamId="team" threadId={T} api={api} proposalsApi={proposalsApi} />);
    await passEnds();
    fireEvent.click(screen.getByRole("button", { name: "Review now" }));
    const dialog = screen.getByRole("dialog");
    // Never a proposal by default.
    expect(
      (within(dialog).getByRole("radio", { name: "Only in this workspace" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Workspace memories (ask a curator)" }),
    );
    expect(dialog.textContent).toContain("Save proposes it to them");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(proposalsApi.propose).toHaveBeenCalledWith("c1", {});
    expect(api.save).not.toHaveBeenCalled();
    expect(region().textContent).toContain("1 proposed to the Workspace's curators.");
  });

  it("keeps a refused candidate in the dialog with the server's words", async () => {
    const api = fakeApi([candidate(), candidate({ id: "c2", statement: "Second" })]);
    api.save.mockImplementation((id: string) =>
      id === "c1"
        ? (Promise.resolve({
            ok: false,
            status: 422,
            error: { code: "lint", message: "This reads like a secret." },
          }) as never)
        : ok({ candidateId: id, item: {} as never }),
    );
    show(<MemoryToast teamId="team" threadId={T} api={api} />);
    await passEnds();
    fireEvent.click(screen.getByRole("button", { name: "Review now" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(within(dialog).getByRole("alert").textContent).toContain("This reads like a secret.");
    expect(within(dialog).queryByDisplayValue("Second")).toBeNull();
    expect(within(dialog).getByDisplayValue("Prefers metric units in every report")).toBeTruthy();
  });

  it("refuses an empty memory before calling the server", async () => {
    const api = fakeApi([candidate()]);
    show(<MemoryToast teamId="team" threadId={T} api={api} />);
    await passEnds();
    fireEvent.click(screen.getByRole("button", { name: "Review now" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Text of memory 1"), { target: { value: " " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(api.save).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("alert").textContent).toContain("Write the memory first.");
  });

  it("Later closes without deciding anything", async () => {
    const api = fakeApi([candidate()]);
    show(<MemoryToast teamId="team" threadId={T} api={api} />);
    await passEnds();
    fireEvent.click(screen.getByRole("button", { name: "Review now" }));
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.save).not.toHaveBeenCalled();
    expect(api.dismiss).not.toHaveBeenCalled();
  });
});
