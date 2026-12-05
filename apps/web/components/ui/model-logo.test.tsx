// @vitest-environment happy-dom
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BUNDLED_MODEL_LOGOS } from "@kaiju/protocol";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ModelLogoIcon, modelLogoSourceLabel } from "./model-logo";

afterEach(cleanup);

/** KOBE-892: the logo beside a model or provider name, always decorative. */
describe("ModelLogoIcon", () => {
  it("draws a one-colour bundled icon in the text colour (a mask), hidden from screen readers", () => {
    const { container } = render(<ModelLogoIcon logo={{ source: "matched", icon: "openai" }} />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.tagName).toBe("SPAN");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.style.maskImage || el.style.getPropertyValue("-webkit-mask-image")).toContain(
      "/model-logos/openai.svg",
    );
  });

  it("shows a coloured bundled icon and an upload as images with an empty alt", () => {
    const { container, rerender } = render(
      <ModelLogoIcon logo={{ source: "matched", icon: "claude" }} />,
    );
    let img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/model-logos/claude.svg");
    expect(img?.getAttribute("alt")).toBe("");
    rerender(<ModelLogoIcon logo={{ source: "uploaded", url: "/v1/model-logos/model/x?v=1" }} />);
    img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/v1/model-logos/model/x?v=1");
  });

  it("falls back to a neutral icon for the default and an older server", () => {
    for (const logo of [{ source: "default" as const }, undefined]) {
      const { container } = render(<ModelLogoIcon logo={logo} />);
      expect(container.querySelector('[data-model-logo="default"]')).not.toBeNull();
      cleanup();
    }
  });

  it("names the source for the Site console", () => {
    expect(modelLogoSourceLabel({ source: "matched", icon: "claude" })).toBe("Automatic: Claude");
    expect(modelLogoSourceLabel({ source: "uploaded", url: "/u" })).toBe("Uploaded");
    expect(modelLogoSourceLabel({ source: "chosen", icon: "qwen" })).toBe("Chosen: Qwen");
    expect(modelLogoSourceLabel({ source: "default" })).toBe("Default (no match)");
  });
});

describe("the bundled icon files", () => {
  it("ships exactly one SVG per bundled icon (and the licence)", () => {
    const dir = join(import.meta.dirname, "../../public/model-logos");
    const files = readdirSync(dir).sort();
    expect(files).toEqual(
      [...BUNDLED_MODEL_LOGOS.map((l) => `${l.id}.svg`), "LICENSE"].sort(),
    );
  });
});
