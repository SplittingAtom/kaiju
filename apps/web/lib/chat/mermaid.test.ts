// @vitest-environment jsdom
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MERMAID_CONFIG, MERMAID_SECURE_KEYS, renderMermaid, svgDataUrl } from "./mermaid";

// The real mermaid (not mocked), so a major bump that changes rendering or sanitising fails here
// (KOBE-861). Labels carry script and HTML written the way a model might; strict mode must leave
// no element, handler or URL that could run anything, and the DOM must not have run it.
const PAYLOAD = `<img src=x onerror="window.__kaijuPwned=1"><script>window.__kaijuPwned=1</script>`;

type Pwned = { __kaijuPwned?: number };

function expectInert(svg: string): void {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(doc.querySelector("script")).toBeNull();
  expect(doc.querySelector("foreignObject")).toBeNull();
  expect(doc.querySelector("img")).toBeNull();
  for (const el of Array.from(doc.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      expect(attr.name.toLowerCase().startsWith("on"), `${el.tagName} ${attr.name}`).toBe(false);
      expect(attr.value.toLowerCase()).not.toContain("javascript:");
    }
  }
  expect((window as unknown as Pwned).__kaijuPwned).toBeUndefined();
}

// happy-dom does no SVG layout; mermaid measures text with getBBox, so give every element a box
// sized from its text (8 px a character, 16 px a line).
type Measurable = { getBBox?: unknown; getComputedTextLength?: unknown };
const proto = SVGElement.prototype as unknown as Measurable;
const saved = { getBBox: proto.getBBox, getComputedTextLength: proto.getComputedTextLength };

beforeAll(() => {
  proto.getBBox = function (this: Element) {
    const width = Math.max(8, (this.textContent ?? "").length * 8);
    return { x: 0, y: 0, width, height: 16 };
  };
  proto.getComputedTextLength = function (this: Element) {
    return (this.textContent ?? "").length * 8;
  };
});

afterAll(() => {
  proto.getBBox = saved.getBBox;
  proto.getComputedTextLength = saved.getComputedTextLength;
});

afterEach(() => {
  delete (window as unknown as Pwned).__kaijuPwned;
  document.body.innerHTML = "";
});

describe("mermaid rendering (real library)", () => {
  it("keeps strict security, SVG labels and the mermaid 11 look", () => {
    expect(MERMAID_CONFIG).toMatchObject({
      securityLevel: "strict",
      htmlLabels: false,
      layout: "dagre",
      theme: "default",
      look: "classic",
      startOnLoad: false,
    });
    expect(Object.isFrozen(MERMAID_CONFIG)).toBe(true);
    expect(MERMAID_SECURE_KEYS).toEqual(
      expect.arrayContaining(["secure", "securityLevel", "htmlLabels", "layout"]),
    );
  });

  it("renders a flowchart and neutralises script in a label and a click", async () => {
    const svg = await renderMermaid(
      "kflow1",
      [
        "graph TD",
        `  A["${PAYLOAD.replaceAll('"', "#quot;")}"] --> B[Done]`,
        `  click A "javascript:window.__kaijuPwned=1"`,
        `  click B call alert(1)`,
      ].join("\n"),
    );
    expect(svg).toContain("<svg");
    expect(svg).toContain("Done");
    expectInert(svg);
  });

  it("renders a sequence diagram and neutralises script in a message", async () => {
    const svg = await renderMermaid(
      "kseq1",
      ["sequenceDiagram", "  Alice->>Bob: hello", `  Bob-->>Alice: ${PAYLOAD}`].join("\n"),
    );
    expect(svg).toContain("Alice");
    expectInert(svg);
  });

  // Front matter and `%%{init}%%` directives are written by the model too. Locked keys are
  // stripped: strict stays strict, labels stay SVG text, and layout stays dagre (elkjs is a
  // throwing stub, so an ELK layout would fail the render).
  const LABEL = `A["${PAYLOAD.replaceAll('"', "#quot;")}"] --> B[Done]`;
  const CLICK = `click A "javascript:window.__kaijuPwned=1"`;
  const frontMatter = (config: string) => `---\nconfig:\n${config}\n---\ngraph LR\n`;
  const directive = (init: object) => `%%{init: ${JSON.stringify(init)}}%%\ngraph LR\n`;
  it.each([
    ["front matter securityLevel", frontMatter("  securityLevel: loose")],
    ["front matter secure: []", frontMatter("  secure: []\n  securityLevel: loose")],
    ["directive securityLevel", directive({ securityLevel: "loose" })],
    ["directive secure: []", directive({ secure: [], securityLevel: "loose" })],
    ["front matter htmlLabels", frontMatter("  htmlLabels: true")],
    ["front matter flowchart.htmlLabels", frontMatter("  flowchart:\n    htmlLabels: true")],
    ["directive htmlLabels", directive({ htmlLabels: true })],
    ["directive flowchart.htmlLabels", directive({ flowchart: { htmlLabels: true } })],
    ["front matter layout", frontMatter("  layout: elk")],
    ["directive layout", directive({ layout: "elk" })],
    ["directive layout elk.stress", directive({ layout: "elk.stress" })],
  ])("ignores %s", async (_name, head) => {
    const svg = await renderMermaid(
      `kcfg${Math.random().toString(36).slice(2)}`,
      [head + `  ${LABEL}`, `  ${CLICK}`].join("\n"),
    );
    expect(svg).toContain("Done");
    expectInert(svg);
  });

  it("resolves mermaid's elkjs to the throwing stub", () => {
    const fromMermaid = createRequire(createRequire(import.meta.url).resolve("mermaid"));
    const path = fromMermaid.resolve("elkjs/lib/elk.bundled.js");
    expect(path).toMatch(/tools[/\\]elkjs-stub[/\\]lib[/\\]elk\.bundled\.js$/);
    const ELK = fromMermaid("elkjs/lib/elk.bundled.js") as new () => unknown;
    expect(() => new ELK()).toThrow(/not shipped in Kaiju/);
  });

  it("renders a use case diagram (usecase-beta, as the agents' guide says)", async () => {
    const svg = await renderMermaid(
      "kuse1",
      ["usecase-beta", "  actor User", "  User --> Login"].join("\n"),
    );
    expect(svg).toContain("Login");
    expectInert(svg);
  });

  it("rejects a diagram it cannot parse", async () => {
    await expect(renderMermaid("kbad1", "not a diagram")).rejects.toThrow();
  });

  it("wraps the SVG as a data URL", () => {
    expect(svgDataUrl("<svg/>")).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
  });
});
