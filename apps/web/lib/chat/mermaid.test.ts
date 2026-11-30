// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MERMAID_CONFIG, renderMermaid, svgDataUrl } from "./mermaid";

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

  it("ignores front matter that tries to loosen the security level", async () => {
    const svg = await renderMermaid(
      "kflow2",
      [
        "---",
        "config:",
        "  securityLevel: loose",
        "---",
        "graph LR",
        `  A["${PAYLOAD.replaceAll('"', "#quot;")}"] --> B`,
        `  click A "javascript:window.__kaijuPwned=1"`,
      ].join("\n"),
    );
    expectInert(svg);
  });

  it("rejects a diagram it cannot parse", async () => {
    await expect(renderMermaid("kbad1", "not a diagram")).rejects.toThrow();
  });

  it("wraps the SVG as a data URL", () => {
    expect(svgDataUrl("<svg/>")).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
  });
});
