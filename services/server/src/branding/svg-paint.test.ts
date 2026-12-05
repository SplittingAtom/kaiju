import { describe, expect, it } from "vitest";
import { GRADIENT_SVG } from "../testing/branding-fixtures.js";
import { svgPaint } from "./svg-paint.js";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const doc = (inner: string, root = 'viewBox="0 0 10 10"') =>
  new TextEncoder().encode(`<svg ${NS} ${root}>${inner}</svg>`);

describe("svgPaint (KOBE-899)", () => {
  it("reads a logo with no paints as one colour, the default black", () => {
    expect(svgPaint(doc('<path d="M0 0h5v5z"/>'))).toEqual({
      oneColour: true,
      colour: "#000000",
      background: false,
    });
  });

  it("treats an empty drawing as one colour with no known colour", () => {
    expect(svgPaint(doc(""))).toEqual({ oneColour: true, colour: null, background: false });
  });

  it("resolves inherited, short-hex, rgb(), named and style paints to one colour", () => {
    const svg = doc(
      '<g fill="#FFF"><path d="M0 0h5v5z"/><circle r="2" style="fill: white"/></g>' +
        '<path d="M1 1h2" fill="none" stroke="rgb(255, 255, 255)"/>' +
        '<rect width="2" height="2" fill="#ffffffcc"/>',
    );
    expect(svgPaint(svg)).toEqual({ oneColour: true, colour: "#ffffff", background: false });
  });

  it("resolves currentColor through the color attribute, black by default", () => {
    expect(svgPaint(doc('<g color="#123456"><path d="M0 0" fill="currentColor"/></g>'))).toEqual({
      oneColour: true,
      colour: "#123456",
      background: false,
    });
    expect(svgPaint(doc('<path d="M0 0" fill="currentcolor"/>'))?.colour).toBe("#000000");
  });

  it("sees two colours, including the default black next to a set one", () => {
    expect(svgPaint(doc('<path d="M0 0" fill="#ff0000"/><path d="M1 1" fill="#00ff00"/>'))).toEqual(
      { oneColour: false, colour: null, background: false },
    );
    expect(svgPaint(doc('<path d="M0 0" fill="#ff0000"/><path d="M1 1"/>'))?.oneColour).toBe(false);
    expect(svgPaint(doc('<path d="M0 0" fill="#ff0000" stroke="#0000ff"/>'))?.oneColour).toBe(
      false,
    );
  });

  it("counts a gradient paint and a <style> rule's colours", () => {
    expect(svgPaint(GRADIENT_SVG)?.oneColour).toBe(false);
    expect(
      svgPaint(doc('<style>.a{fill:#ff0000}</style><path class="a" d="M0 0" fill="#000"/>'))
        ?.oneColour,
    ).toBe(false);
  });

  it("ignores masks and clip paths, which never show their own colour", () => {
    expect(
      svgPaint(
        doc(
          '<mask id="m"><rect width="10" height="10" fill="white"/></mask>' +
            '<path d="M0 0" fill="#222222" mask="url(#m)"/>',
        ),
      ),
    ).toEqual({ oneColour: true, colour: "#222222", background: false });
  });

  it("keeps an unknown colour name as one colour it cannot name", () => {
    expect(svgPaint(doc('<path d="M0 0" fill="rebeccapurple"/>'))).toEqual({
      oneColour: true,
      colour: null,
      background: false,
    });
  });

  it("finds a full-size background shape", () => {
    const bg = (rect: string, root?: string) => svgPaint(doc(`${rect}<path d="M1 1"/>`, root));
    expect(bg('<rect width="100%" height="100%" fill="#fff"/>')?.background).toBe(true);
    expect(bg('<rect width="10" height="10" fill="#fff"/>')?.background).toBe(true);
    expect(
      bg('<rect x="0" y="0" width="64" height="32" fill="#fff"/>', 'width="64" height="32"')
        ?.background,
    ).toBe(true);
    expect(bg('<rect width="10" height="10" fill="none" stroke="#000"/>')?.background).toBe(false);
    expect(bg('<rect x="2" width="10" height="10"/>')?.background).toBe(false);
    expect(bg('<rect width="5" height="10"/>')?.background).toBe(false);
  });

  it("answers null for an SVG the reader refuses", () => {
    expect(svgPaint(doc("<script>alert(1)</script>"))).toBeNull();
  });
});
