/**
 * How Kaiju renders Mermaid artifacts (KOBE-130, KOBE-861). Diagrams are written by models, so:
 *
 * - `securityLevel: "strict"`: mermaid sanitises every label with DOMPurify and drops click
 *   handlers and links that would run script. It is one of mermaid's "secure" keys, so a
 *   diagram's front matter or `%%{init}%%` directive cannot loosen it.
 * - `htmlLabels: false` (root level; mermaid 12 deprecates `flowchart.htmlLabels`): labels are SVG
 *   text, since the result is shown as an `<img>`, which cannot show `foreignObject` HTML.
 * - `layout: "dagre"`, `theme: "default"`, `look: "classic"`: mermaid 12 changed its defaults to
 *   ELK and the `redux-color`/`neo` look; Kaiju keeps the mermaid 11 appearance, and the ELK chunk
 *   (elkjs) only loads when a diagram asks for `layout: elk` itself.
 */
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
  mermaid.initialize({ ...MERMAID_CONFIG });
  const { svg } = await mermaid.render(id, text);
  return svg;
}

/** The SVG as an inert image source: an `<img>` runs no script and fetches nothing. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
