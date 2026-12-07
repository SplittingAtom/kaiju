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

/**
 * KOBE-868: mermaid lays a diagram out in a scratch SVG (`#<id>`) in the live page, puts the
 * diagram's stylesheet there as a `<style>` (`document.createElement("style")`, filled through
 * `innerHTML`, then `svg.insertBefore`), serialises the scratch SVG and parses it again in
 * DOMPurify. The page CSP (`lib/security/csp.ts`) allows only nonced `<style>`, and Chromium
 * checks it on both (a `DOMParser` document inherits the page's policy; an empty block or a
 * non-CSS `type` is refused as well), so every diagram logged two refused inline styles.
 *
 * So, while a render runs, that one `<style>` never reaches a document: when its `innerHTML` is set
 * to rules scoped to `#<id>` while the scratch SVG exists, the rules are kept aside and the scratch SVG's next
 * `insertBefore` puts a placeholder there instead, an SVG `<desc>` marked `data-kaiju-style`
 * (never rendered). Any other `<style>` made meanwhile (another component) behaves as usual.
 * Layout is unchanged: the refused stylesheet never applied to the scratch SVG either. The
 * placeholder survives serialising and DOMPurify (a literal tag in serialised markup is always a
 * real tag: `<` in text is written `&lt;` and quotes in attribute values `&quot;`, so a label
 * cannot forge it) and becomes a `<style>` holding the rules, escaped as XML text. Rules that
 * contain markup are dropped, as DOMPurify (`SAFE_FOR_XML`) drops such a `<style>`.
 *
 * Not a nonce: a nonced block would apply diagram CSS (front matter `themeCSS`, classDefs, written
 * by the model) to the live page while measuring, which could fetch `url(…)`s from this origin.
 */
const SVG_NS = "http://www.w3.org/2000/svg";
const STYLE_MARK = "data-kaiju-style";
const STYLE_PLACEHOLDER = `<desc ${STYLE_MARK}=""></desc>`;

function escapeXmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function innerHtmlDescriptor(): PropertyDescriptor {
  for (let p: object | null = HTMLStyleElement.prototype; p; p = Object.getPrototypeOf(p)) {
    const found = Object.getOwnPropertyDescriptor(p, "innerHTML");
    if (found?.get && found.set) return found;
  }
  throw new Error("innerHTML is not an accessor");
}

/** Removes an own property so the prototype's applies again. */
function unshadow(target: object, key: "createElement" | "innerHTML" | "insertBefore"): void {
  Reflect.deleteProperty(target, key);
}

/**
 * Runs `render` (mermaid rendering diagram `id`) with the scratch SVG's `<style>` kept out of the
 * DOM (see above); returns its result and the stylesheet it would have held.
 */
async function withStyleKeptAside<T>(
  doc: Document,
  id: string,
  render: () => Promise<T>,
): Promise<{ result: T; rules: string }> {
  const html = innerHtmlDescriptor();
  const original = doc.createElement;
  const shadowed: object[] = [];
  let rules: string | undefined;

  const divert = (style: HTMLElement, value: unknown, scratch: Element): void => {
    rules = String(value);
    const placeholder = doc.createElementNS(SVG_NS, "desc");
    placeholder.setAttribute(STYLE_MARK, "");
    shadowed.push(scratch);
    Object.defineProperty(scratch, "insertBefore", {
      configurable: true,
      value: (node: Node, child: Node | null) => {
        unshadow(scratch, "insertBefore");
        return scratch.insertBefore(node === style ? placeholder : node, child);
      },
    });
  };

  const patched = function (this: Document, tagName: string, options?: ElementCreationOptions) {
    const el = original.call(this, tagName, options);
    if (el.localName !== "style") return el;
    shadowed.push(el);
    Object.defineProperty(el, "innerHTML", {
      configurable: true,
      get: () => html.get?.call(el) as string,
      set: (value: unknown) => {
        unshadow(el, "innerHTML");
        const scratch = doc.getElementById(id);
        const ours = String(value).startsWith(`#${id}`); // mermaid scopes its rules to `#<id>`
        if (rules === undefined && ours && scratch?.namespaceURI === SVG_NS) {
          divert(el, value, scratch);
        }
        else html.set?.call(el, value);
      },
    });
    return el;
  };

  // An own property shadows Document.prototype.createElement; removing it restores the original.
  Object.defineProperty(doc, "createElement", { value: patched, configurable: true });
  try {
    const result = await render();
    return { result, rules: rules ?? "" };
  } finally {
    unshadow(doc, "createElement");
    for (const target of shadowed) {
      unshadow(target, "innerHTML");
      unshadow(target, "insertBefore");
    }
  }
}

// One render at a time (mermaid queues its renders too), so the patch belongs to one diagram.
let renderQueue: Promise<unknown> = Promise.resolve();

/** Renders one diagram to SVG markup; throws when mermaid cannot parse or lay it out. */
export function renderMermaid(id: string, text: string): Promise<string> {
  const next = renderQueue.then(() => renderNow(id, text));
  renderQueue = next.catch(() => undefined);
  return next;
}

async function renderNow(id: string, text: string): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ ...MERMAID_CONFIG, secure: [...MERMAID_SECURE_KEYS] });
  const { result, rules } = await withStyleKeptAside(document, id, () => mermaid.render(id, text));
  const css = rules.includes("<") ? "" : escapeXmlText(rules);
  return result.svg.replace(STYLE_PLACEHOLDER, `<style>${css}</style>`);
}

/** The SVG as an inert image source: an `<img>` runs no script and fetches nothing. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
