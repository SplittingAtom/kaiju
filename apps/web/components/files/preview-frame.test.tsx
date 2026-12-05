// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREVIEW_MESSAGE_TAG } from "@kaiju/protocol";
import { ComposerInsertChannel } from "../../lib/apps/app-context";
import { PagePickStore } from "../../lib/chat/page-picks";
import type { ChatSession } from "../../lib/chat/session";
import { ChatSessionContext } from "../chat/kaiju-runtime";
import { PreviewFrame } from "./preview-frame";

/** KOBE-880 (HI12): the preview tools of a rendered HTML page. */
afterEach(cleanup);
const tag = PREVIEW_MESSAGE_TAG;
const SOURCE = "<!doctype html>\n<main>\n  <h1>Markets</h1>\n</main>";

function show(withSession = true) {
  const session = {
    pagePicks: new PagePickStore(),
    composerInserts: new ComposerInsertChannel(),
  } as unknown as ChatSession;
  const frame = (
    <PreviewFrame
      src="/v1/workspace/frame?path=a.html"
      title="a.html"
      name="a.html"
      source={SOURCE}
    />
  );
  render(
    withSession ? (
      <ChatSessionContext.Provider value={session}>{frame}</ChatSessionContext.Provider>
    ) : (
      frame
    ),
  );
  const iframe = withWindow(screen.getByTitle("a.html") as HTMLIFrameElement);
  return { session, iframe };
}

/** happy-dom loads no iframe pages: give the frame a window of its own to post from and to. */
function withWindow(iframe: HTMLIFrameElement): HTMLIFrameElement {
  const own = { postMessage: vi.fn() };
  Object.defineProperty(iframe, "contentWindow", { value: own, configurable: true });
  return iframe;
}

/** A message as the frame's bridge posts it (opaque origin), from `source`. */
function post(data: unknown, source: unknown, origin = "null") {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as Window }));
  });
}

describe("toolbar (ac-1)", () => {
  it("sets Phone, Tablet and Desktop widths", () => {
    const { iframe } = show();
    expect(screen.getByRole("button", { name: "Desktop" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Phone" }));
    expect(iframe.style.width).toBe("390px");
    expect(screen.getByRole("button", { name: "Phone" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Tablet" }));
    expect(iframe.style.width).toBe("820px");
    fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
    expect(iframe.style.width).toBe("100%");
  });

  it("zooms in and out within its levels", () => {
    const { iframe } = show();
    const zoom = () => screen.getByRole("status", { name: "Zoom" }).textContent;
    expect(zoom()).toBe("100%");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(zoom()).toBe("75%");
    expect(iframe.style.transform).toBe("scale(0.75)");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(zoom()).toBe("50%");
    expect((screen.getByRole("button", { name: "Zoom out" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(zoom()).toBe("75%");
  });

  it("Reload loads the page again and clears its errors", () => {
    const { iframe } = show();
    post({ tag, type: "error", message: "boom" }, iframe.contentWindow);
    expect(screen.getByRole("button", { name: /Page errors: 1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    const again = screen.getByTitle("a.html");
    expect(again).not.toBe(iframe);
    expect(screen.queryByRole("button", { name: /Page errors/ })).toBeNull();
  });
});

describe("page errors (ac-2, ac-4)", () => {
  it("counts and lists the frame's errors; Send to agent fills the composer", () => {
    const { session, iframe } = show();
    const listener = vi.fn(() => true);
    session.pagePicks.attach("t1");
    session.composerInserts.listen("t1", listener);
    post({ tag, type: "error", message: "x is not defined", line: 3 }, iframe.contentWindow);
    post({ tag, type: "error", message: "<img src=x onerror=alert(1)>" }, iframe.contentWindow);
    fireEvent.click(screen.getByRole("button", { name: "Page errors: 2" }));
    const list = screen.getByRole("list", { name: "Page errors" });
    expect(list.textContent).toContain("x is not defined");
    expect(list.textContent).toContain("line 3");
    // Shown as text, never as markup.
    expect(list.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(list.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    expect(listener).toHaveBeenCalledWith(
      "Script errors in a.html:\n- x is not defined (line 3)\n- <img src=x onerror=alert(1)>",
      "the page's errors",
    );
  });

  it("ignores messages from another window, another origin, or of another shape", () => {
    const { iframe } = show();
    post({ tag, type: "error", message: "spoof" }, window);
    post({ tag, type: "error", message: "spoof" }, iframe.contentWindow, "https://evil.example");
    post({ tag, type: "error", message: "x", extra: 1 }, iframe.contentWindow);
    post({ tag: "other", type: "error", message: "x" }, iframe.contentWindow);
    expect(screen.queryByRole("button", { name: /Page errors/ })).toBeNull();
  });

  it("says so when no conversation is open to send to", () => {
    const { iframe } = show();
    post({ tag, type: "error", message: "boom" }, iframe.contentWindow);
    fireEvent.click(screen.getByRole("button", { name: "Page errors: 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    expect(screen.getByRole("status", { name: "Preview notice" }).textContent).toMatch(
      /Open a conversation/,
    );
  });
});

describe("pick an element (ac-3)", () => {
  it("asks the frame to pick, then adds a chip naming the element and its line", () => {
    const { session, iframe } = show();
    session.pagePicks.attach("t1");
    const sent = (iframe.contentWindow as unknown as { postMessage: ReturnType<typeof vi.fn> })
      .postMessage;
    const button = screen.getByRole("button", { name: "Pick an element" });
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(sent).toHaveBeenCalledWith({ tag, type: "pick", on: true }, "*");
    post(
      { tag, type: "pick", element: "h1", text: "Markets", selector: "main > h1", index: 0 },
      iframe.contentWindow,
    );
    expect(session.pagePicks.forDraft("t1")).toEqual([
      '<h1> "Markets" (main > h1) in a.html, line 3',
    ]);
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("drops a pick the member did not ask for (the page's own script can post one)", () => {
    const { session, iframe } = show();
    session.pagePicks.attach("t1");
    const pick = {
      tag,
      type: "pick",
      element: "h1",
      text: "Markets",
      selector: "main > h1",
      index: 0,
    };
    post(pick, iframe.contentWindow);
    expect(session.pagePicks.forDraft("t1")).toEqual([]);
    const button = screen.getByRole("button", { name: "Pick an element" });
    fireEvent.click(button);
    post(pick, iframe.contentWindow);
    // Only one pick per click: a second one from the page is dropped too.
    post(pick, iframe.contentWindow);
    expect(session.pagePicks.forDraft("t1")).toHaveLength(1);
  });

  it("turns pick mode off on Escape in the page (pick-end) or a second click", () => {
    const { iframe } = show();
    const sent = (iframe.contentWindow as unknown as { postMessage: ReturnType<typeof vi.fn> })
      .postMessage;
    const button = screen.getByRole("button", { name: "Pick an element" });
    fireEvent.click(button);
    post({ tag, type: "pick-end" }, iframe.contentWindow);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(sent).toHaveBeenLastCalledWith({ tag, type: "pick", on: false }, "*");
  });

  it("works without a chat session as a plain preview (no pick, no send)", () => {
    show(false);
    expect(
      (screen.getByRole("button", { name: "Pick an element" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
