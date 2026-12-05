import type { LogoPaint } from "@kaiju/protocol";
import { checkSvg, length, type SvgSink } from "./svg.js";

/**
 * What an SVG logo's paints come to (KOBE-899, docs/theming.md §2.1), read from the TH8 reader's
 * own walk (`checkSvg`'s sink), so the Appearance page can suggest "Logo takes the theme colour"
 * for a one-colour logo and warn when its colour is hard to see on the light or the dark bar.
 *
 * Every drawn shape's fill (default black) and stroke (default none) is resolved through
 * inheritance (`fill`/`stroke` attributes and `style` declarations; `currentColor` through
 * `color`); colours in a `<style>` element count too (their selectors are not matched). A
 * gradient or pattern paint is several colours. Shapes inside `mask` and `clipPath` never show
 * their own colour and are skipped. A background is a filled `rect` at the image's origin that is
 * as large as the image (`100%`, or the viewBox's or root's width and height).
 */

const SHAPES = new Set([
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
]);
/** Shapes with no inside: their fill never shows. */
const NO_FILL = new Set(["line"]);
/** Content that never shows its own colour. */
const HIDDEN = new Set(["mask", "clippath"]);

/** Plain CSS colour names an exported logo uses, as `#rrggbb`. */
const NAMED: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  lime: "#00ff00",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  aqua: "#00ffff",
  magenta: "#ff00ff",
  fuchsia: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  maroon: "#800000",
  navy: "#000080",
  olive: "#808000",
  purple: "#800080",
  teal: "#008080",
  orange: "#ffa500",
};

const byte = (n: number): string =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

/** A paint value as `#rrggbb`, `none`, `current`, `several` (gradient), or the raw lowercase text. */
function colourOf(raw: string): string {
  const v = raw
    .trim()
    .toLowerCase()
    .replace(/\s*!important$/, "");
  if (v === "none" || v === "transparent") return "none";
  if (v === "currentcolor") return "current";
  if (v.startsWith("url(")) return "several";
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)?.[1];
  if (hex !== undefined) {
    if (hex.length === 3 || hex.length === 4)
      return `#${[...hex.slice(0, 3)].map((c) => c + c).join("")}`;
    if (hex.length === 6 || hex.length === 8) return `#${hex.slice(0, 6)}`;
    return v;
  }
  const rgb =
    /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:[\s,/]+[\d.]+%?)?\s*\)$/.exec(v);
  if (rgb) {
    const channel = (c: string) =>
      c.endsWith("%") ? (Number(c.slice(0, -1)) * 255) / 100 : Number(c);
    return `#${[rgb[1], rgb[2], rgb[3]].map((c) => byte(channel(c ?? "0"))).join("")}`;
  }
  return NAMED[v] ?? v;
}

/** `name: value` pairs of a style attribute (comments removed). */
function declarations(style: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of style.replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (name && value) out.set(name, value);
  }
  return out;
}

interface Inherited {
  readonly fill: string;
  readonly stroke: string;
  readonly color: string;
  readonly hidden: boolean;
}

const ROOT: Inherited = { fill: "#000000", stroke: "none", color: "#000000", hidden: false };

const FULL = /^\s*100(?:\.0+)?%\s*$/;
const AT_ORIGIN = (v: string | undefined, origin: number) =>
  v === undefined || Number(v.replace(/px$/, "").trim()) === origin;

class PaintSink implements SvgSink {
  readonly colours = new Set<string>();
  background = false;
  private readonly stack: Inherited[] = [];
  private box: { x: number; y: number; w: number; h: number } | null = null;
  private inStyle = 0;

  private resolve(value: string, inherited: string, color: string): string {
    const c = colourOf(value);
    if (c === "inherit") return inherited;
    return c === "current" ? color : c;
  }

  private rootBox(attrs: ReadonlyMap<string, string>): void {
    const vb = (attrs.get("viewbox") ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite)) {
      const [x = 0, y = 0, w = 0, h = 0] = vb;
      this.box = { x, y, w, h };
      return;
    }
    const [w, h] = [length(attrs.get("width")), length(attrs.get("height"))];
    if (w !== null && h !== null) this.box = { x: 0, y: 0, w, h };
  }

  private covers(attrs: ReadonlyMap<string, string>): boolean {
    const box = this.box ?? { x: 0, y: 0, w: NaN, h: NaN };
    const side = (v: string | undefined, full: number) =>
      v !== undefined && (FULL.test(v) || length(v) === full);
    return (
      AT_ORIGIN(attrs.get("x"), box.x) &&
      AT_ORIGIN(attrs.get("y"), box.y) &&
      side(attrs.get("width"), box.w) &&
      side(attrs.get("height"), box.h)
    );
  }

  open(element: string, raw: readonly (readonly [string, string])[], selfClosing: boolean): void {
    const attrs = new Map(raw.map(([k, v]) => [k.toLowerCase(), v] as const));
    for (const [k, v] of declarations(attrs.get("style") ?? "")) attrs.set(k, v);
    const parent = this.stack.at(-1) ?? ROOT;
    if (this.stack.length === 0) this.rootBox(attrs);
    const color = attrs.has("color")
      ? this.resolve(attrs.get("color") ?? "", parent.color, parent.color)
      : parent.color;
    const own: Inherited = {
      fill: attrs.has("fill")
        ? this.resolve(attrs.get("fill") ?? "", parent.fill, color)
        : parent.fill,
      stroke: attrs.has("stroke")
        ? this.resolve(attrs.get("stroke") ?? "", parent.stroke, color)
        : parent.stroke,
      color,
      hidden: parent.hidden || HIDDEN.has(element),
    };
    if (SHAPES.has(element) && !own.hidden) {
      const fill = NO_FILL.has(element) ? "none" : own.fill;
      if (fill !== "none") this.colours.add(fill);
      if (own.stroke !== "none") this.colours.add(own.stroke);
      if (element === "rect" && fill !== "none" && this.covers(attrs)) this.background = true;
    }
    if (element === "style" && !selfClosing) this.inStyle += 1;
    if (!selfClosing) this.stack.push(own);
  }

  close(element: string): void {
    if (element === "style" && this.inStyle > 0) this.inStyle -= 1;
    this.stack.pop();
  }

  text(value: string): void {
    if (this.inStyle === 0) return;
    for (const m of value.matchAll(/(?:^|[;{\s])(fill|stroke|color)\s*:\s*([^;}]+)/gi)) {
      const c = colourOf(m[2] ?? "");
      if (c !== "none" && c !== "current" && c !== "inherit") this.colours.add(c);
    }
  }
}

const HEX = /^#[0-9a-f]{6}$/;

/** The paints of an SVG logo; null when the reader refuses it. */
export function svgPaint(bytes: Uint8Array): LogoPaint | null {
  const sink = new PaintSink();
  if (!checkSvg(bytes, undefined, sink).ok) return null;
  const colours = [...sink.colours];
  const oneColour = colours.length <= 1 && !sink.colours.has("several");
  const only = colours.length === 1 ? (colours[0] ?? "") : "";
  return {
    oneColour,
    colour: oneColour && HEX.test(only) ? only : null,
    background: sink.background,
  };
}
