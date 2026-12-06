import { describe, expect, it } from "vitest";
import { DEFAULT_SURFACES } from "./accent.js";
import { LOGO_BAR_BACKGROUNDS, LOGO_CONTRAST_MIN, checkLogoColours, logoContrast } from "./logo.js";

describe("logo colours (KOBE-899)", () => {
  it("measures against each scheme's bar: the page and the panel of the default surfaces", () => {
    expect(LOGO_BAR_BACKGROUNDS).toEqual({
      light: [DEFAULT_SURFACES.light.page, DEFAULT_SURFACES.light.panel],
      dark: [DEFAULT_SURFACES.dark.page, DEFAULT_SURFACES.dark.panel],
    });
    expect(LOGO_CONTRAST_MIN).toBe(3);
  });

  it("gives the lowest ratio over the scheme's bar backgrounds", () => {
    expect(logoContrast("#000000", "light")).toBeCloseTo(18.9, 0);
    // White on the light bar: the grey page (KOBE-912) and the panel are barely darker.
    expect(logoContrast("#ffffff", "light")).toBeLessThan(1.2);
    expect(logoContrast("#ffffff", "dark")).toBeGreaterThan(14);
  });

  it("refuses a colour under 3:1 on its own scheme's bar, and passes the defaults", () => {
    expect(checkLogoColours({ light: null, dark: null })).toEqual([]);
    expect(checkLogoColours({ light: "#1b1b1f", dark: "#f0f0f0" })).toEqual([]);
    const failures = checkLogoColours({ light: "#ffffff", dark: "#000000" });
    expect(failures.map((f) => [f.rule, f.scheme])).toEqual([
      ["logo_on_bar", "light"],
      ["logo_on_bar", "dark"],
    ]);
    expect(failures[0]?.required).toBe(3);
    expect(failures[0]?.ratio).toBeLessThan(3);
    // Only the scheme it is set for is measured.
    expect(checkLogoColours({ light: null, dark: "#ffffff" })).toEqual([]);
  });
});
