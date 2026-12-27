// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppIconGlyph } from "./app-icon";

/**
 * KOBE-1134: an app's own icon (the server's inline-safe SVG variant or a checked `data:` image),
 * checked again here by the logo rules (KOBE-1101's `inlineSafeMarkup`); anything else, or no
 * icon, is the generic app icon.
 */
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const SAFE = `<svg ${NS} viewBox="0 0 8 8" fill="currentColor"><path d="M0 0h8v8z" fill="currentColor"/></svg>`;
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const kind = (el: Element | null) => el?.getAttribute("data-kaiju-app-icon");

afterEach(cleanup);

describe("AppIconGlyph (KOBE-1134)", () => {
  it("inlines the server's variant, sized and decorative, so it takes the theme colour", () => {
    const { container } = render(<AppIconGlyph icon={{ svg: SAFE }} className="size" />);
    const span = container.firstElementChild;
    expect(kind(span)).toBe("svg");
    expect(span?.getAttribute("aria-hidden")).toBe("true");
    expect(span?.getAttribute("class")).toContain("size");
    const svg = span?.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("16");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.querySelector("path")?.getAttribute("d")).toBe("M0 0h8v8z");
  });

  it("never inserts markup the logo check refuses: the generic icon instead", () => {
    for (const hostile of [
      `<svg ${NS}><script>alert(1)</script></svg>`,
      `<svg ${NS} onload="alert(1)"></svg>`,
      `<svg ${NS}><path d="M0 0" style="fill:red"/></svg>`,
      `<svg ${NS}><use href='https://x.test/a#b'/></svg>`,
      `<svg ${NS}><path d="&#106;avascript:"/></svg>`,
      `<img src=x onerror=alert(1)>`,
      `<svg ${NS}></svg><script>alert(1)</script>`,
    ]) {
      const { container, unmount } = render(<AppIconGlyph icon={{ svg: hostile }} />);
      expect(kind(container.firstElementChild), hostile).toBe("generic");
      expect(container.querySelector("script, img, use")).toBeNull();
      unmount();
    }
  });

  it("shows a raster only as a data: image of an accepted type", () => {
    const { container } = render(<AppIconGlyph icon={{ image: PNG }} />);
    const img = container.querySelector("img");
    expect(kind(img)).toBe("image");
    expect(img?.getAttribute("src")).toBe(PNG);
    expect(img?.getAttribute("alt")).toBe("");
    for (const bad of [
      "https://icons.test/a.png",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PGgxPg==",
      "javascript:alert(1)",
      `data:image/png;base64,${"A".repeat(200_000)}`,
    ]) {
      const r = render(<AppIconGlyph icon={{ image: bad }} />);
      expect(kind(r.container.firstElementChild), bad.slice(0, 40)).toBe("generic");
      r.unmount();
    }
  });

  it("falls back to the generic icon without an icon (or from an older server)", () => {
    for (const icon of [null, undefined, {} as never, { svg: 7 } as never]) {
      const { container, unmount } = render(<AppIconGlyph icon={icon} />);
      expect(kind(container.firstElementChild)).toBe("generic");
      unmount();
    }
  });
});
