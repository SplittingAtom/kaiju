/**
 * How Kaiju renders Mermaid artifacts (KOBE-130, KOBE-861). Diagrams are written by models, so:
 *
 * - `securityLevel: "strict"`: mermaid sanitises the SVG with DOMPurify and drops click handlers
 *   and links that would run script.
 * - `htmlLabels: false` (root level; mermaid 12 deprecates `flowchart.htmlLabels`): labels are SVG
 *   text, never `foreignObject` HTML. HTML labels would make mermaid put a label's `<img>` into the
 *   live page while measuring it, which fetches its `src`.
 * - `layout: "dagre"`, `theme: "default"`, `look: "classic"`: mermaid 12 changed its defaults to
 *   ELK and the `redux-color`/`neo` look; Kaiju keeps the mermaid 11 appearance.
 * - `secure`: keys a diagram's front matter or `%%{init}%%` directive may not set (mermaid strips
 *   them, also inside per-diagram sections such as `flowchart.htmlLabels`). Mermaid's own list plus
 *   `htmlLabels` and `layout`. Locking `layout` keeps every diagram on dagre: elkjs (EPL-2.0 OR
 *   GPL-3.0) is replaced by a throwing stub (`tools/elkjs-stub`, pnpm-workspace.yaml override).
 */
export const MERMAID_SECURE_KEYS = Object.freeze([
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "suppressErrorRendering",
  "maxEdges",
  "htmlLabels",
  "layout",
] as const);

export const MERMAID_CONFIG = Object.freeze({
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  layout: "dagre",
  theme: "default",
  look: "classic",
} as const);

/** Renders one diagram to SVG markup; throws when mermaid cannot parse or lay it out. */
export async function renderMermaid(id: string, text: string): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ ...MERMAID_CONFIG, secure: [...MERMAID_SECURE_KEYS] });
  const { svg } = await mermaid.render(id, text);
  return svg;
}

/** The SVG as an inert image source: an `<img>` runs no script and fetches nothing. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
