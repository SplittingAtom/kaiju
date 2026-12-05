// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  PREVIEW_BRIDGE_JS,
  PREVIEW_ERRORS_MAX,
  PREVIEW_MESSAGE_TAG,
  previewFrameMessageSchema,
} from "@kaiju/protocol";

/**
 * KOBE-880 (HI12): the bridge script the frame routes put in a workspace page, run against this
 * document with a stand-in parent window. Every message it posts must pass the host's schema.
 */
const tag = PREVIEW_MESSAGE_TAG;

function runBridge() {
  const parent = { postMessage: vi.fn() };
  const own = {
    parent,
    addEventListener: (type: string, fn: EventListener, capture?: boolean) =>
      window.addEventListener(type, fn, capture),
  };
  new Function("window", "document", "ErrorEvent", PREVIEW_BRIDGE_JS)(own, document, ErrorEvent);
  const posted = () => parent.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>);
  const fromParent = (data: unknown, source: unknown = parent) =>
    window.dispatchEvent(new MessageEvent("message", { data, source: source as Window }));
  return { parent, posted, fromParent };
}

describe("preview bridge in a page", () => {
  it("reports errors, picks only when its parent asks, and posts only valid shapes", () => {
    document.body.innerHTML =
      '<main><p class="lead intro">One</p><p id="buy">Buy   now</p><p>Three</p></main>';
    const { parent, posted, fromParent } = runBridge();

    window.dispatchEvent(
      new ErrorEvent("error", { message: "x is not defined", lineno: 12, colno: 3 }),
    );
    expect(posted().at(-1)).toEqual({
      tag,
      type: "error",
      message: "x is not defined",
      line: 12,
      column: 3,
    });

    // Not picking yet: a click is the page's own.
    const third = document.querySelectorAll("p")[2] as HTMLElement;
    third.click();
    expect(posted()).toHaveLength(1);

    // Another window asking is ignored; so is a malformed request from the parent.
    fromParent({ tag, type: "pick", on: true }, window);
    fromParent({ tag, type: "pick", on: "yes" });
    third.click();
    expect(posted()).toHaveLength(1);

    // The parent asks: the next click is swallowed and reported.
    fromParent({ tag, type: "pick", on: true });
    const pageClick = vi.fn();
    third.addEventListener("click", pageClick);
    third.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(third.style.outline).toContain("2px");
    third.click();
    expect(pageClick).not.toHaveBeenCalled();
    expect(third.getAttribute("style")).toBeNull(); // outline removed again
    expect(posted().at(-1)).toEqual({
      tag,
      type: "pick",
      element: "p",
      text: "Three",
      selector: "body > main > p:nth-of-type(3)",
      index: 2,
    });

    // One pick per request; an id makes a short selector.
    fromParent({ tag, type: "pick", on: true });
    (document.getElementById("buy") as HTMLElement).click();
    expect(posted().at(-1)).toMatchObject({ selector: "p#buy", id: "buy", text: "Buy now" });
    fromParent({ tag, type: "pick", on: true });
    (document.querySelector(".lead") as HTMLElement).click();
    expect(posted().at(-1)).toMatchObject({
      selector: "body > main > p.lead.intro:nth-of-type(1)",
    });

    // Escape ends pick mode.
    fromParent({ tag, type: "pick", on: true });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(posted().at(-1)).toEqual({ tag, type: "pick-end" });

    for (const m of posted()) expect(previewFrameMessageSchema.safeParse(m).success).toBe(true);
    for (const call of parent.postMessage.mock.calls) expect(call[1]).toBe("*");
  });

  it("stops reporting after the cap", () => {
    const { posted } = runBridge();
    for (let i = 0; i < PREVIEW_ERRORS_MAX + 5; i++) {
      window.dispatchEvent(new ErrorEvent("error", { message: `e${i}` }));
    }
    expect(posted().filter((m) => m["type"] === "error")).toHaveLength(PREVIEW_ERRORS_MAX);
  });
});
