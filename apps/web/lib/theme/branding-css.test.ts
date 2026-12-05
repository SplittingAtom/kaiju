import { deriveAccent, PRESET_IDS, type ThemeSettings } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { BRANDING_CSS_ALLOWED, brandingCss } from "./branding-css";
import { PRESET_SCHEME_TOKENS, PRESETS } from "./presets";
import { block, declarations } from "./theme-css-source.test-helpers";

/** KOBE-500 (TH5, ac-2): the theme <style> is token declarations in theme.css's three blocks. */
const CUSTOM: ThemeSettings = {
  preset: "custom",
  accent: "#0f766e",
  corners: "round",
  font: "serif",
};
const THEMES: ThemeSettings[] = [
  ...PRESET_IDS.filter((id) => id !== "default").map((preset) => ({ preset })),
  CUSTOM,
  { preset: "custom", accent: "#ffd400", corners: "sharp", font: "system" },
];

function blocks(css: string, scope = ":root") {
  return {
    light: declarations(block(css, scope)),
    chosenDark: declarations(block(css, `${scope}[data-theme="dark"]`)),
    osDark: declarations(
      block(
        block(css, "@media (prefers-color-scheme: dark)"),
        `${scope}:not([data-theme="light"])`,
      ),
    ),
  };
}

const ALLOWED_NAME =
  /^--(?:kaiju-brand-[\w-]+|kaiju-radius-[\w-]+|kaiju-font-sans|kaiju-font-mono|ring|kaiju-composer-focus)$/;
const PRESET_NAMES = new Set<string>(PRESET_SCHEME_TOKENS);

describe("brandingCss", () => {
  it("is empty for the default preset: theme.css already is it", () => {
    expect(brandingCss({ preset: "default" })).toBe("");
    expect(brandingCss({ preset: "default" }, "#preview")).toBe("");
  });

  it.each(THEMES)("has the three blocks, the two dark ones equal (%o)", (theme) => {
    const css = brandingCss(theme);
    const { light, chosenDark, osDark } = blocks(css);
    expect(light.length).toBeGreaterThan(0);
    expect(chosenDark.length).toBeGreaterThan(0);
    expect(osDark).toEqual(chosenDark);
    // Nothing but the three blocks.
    expect(css.match(/\{/g)).toHaveLength(4);
  });

  it.each(THEMES)("declares only theme tokens, in the allowed characters (%o)", (theme) => {
    const css = brandingCss(theme);
    expect(css).toMatch(BRANDING_CSS_ALLOWED);
    expect(BRANDING_CSS_ALLOWED.test(css)).toBe(true);
    const { light, chosenDark } = blocks(css);
    for (const [name] of [...light, ...chosenDark]) {
      const ok = ALLOWED_NAME.test(name) || (theme.preset !== "custom" && PRESET_NAMES.has(name));
      expect(ok, name).toBe(true);
    }
    expect(css).not.toMatch(/url\(|@import|expression|\\/i);
  });

  it("the allow-list is the plan's and rejects what could escape a declaration", () => {
    expect(BRANDING_CSS_ALLOWED.source).toBe(String.raw`^[\s\w:;{}()#.,%/@"=[\]-]*$`);
    for (const bad of ["a<b", "x'y", "\\61", "a!important", "*{}", "a>b", "a&b"]) {
      expect(BRANDING_CSS_ALLOWED.test(bad), bad).toBe(false);
    }
  });

  it("scopes every block to the preview root", () => {
    const css = brandingCss({ preset: "forest" }, "#preview-light");
    const { light, chosenDark, osDark } = blocks(css, "#preview-light");
    expect(new Map(light).get("--kaiju-brand-primary")).toBe(
      PRESETS.forest.light["--kaiju-brand-primary"],
    );
    expect(new Map(chosenDark).get("--kaiju-brand-primary")).toBe(
      PRESETS.forest.dark["--kaiju-brand-primary"],
    );
    expect(osDark).toEqual(chosenDark);
    expect(css).not.toContain(":root");
  });

  it("refuses a scope that is not :root or an id", () => {
    for (const scope of ["body", "#a{}", ":root, html", "#1x", ""]) {
      expect(() => brandingCss({ preset: "slate" }, scope), scope).toThrow(/scope/);
    }
  });

  it("a preset sets its light and dark values, corners and typeface", () => {
    const { light, chosenDark } = blocks(brandingCss({ preset: "ember" }));
    const l = new Map(light);
    const d = new Map(chosenDark);
    for (const token of PRESET_SCHEME_TOKENS) {
      expect(l.get(token), token).toBe(PRESETS.ember.light[token]);
      expect(d.get(token), token).toBe(PRESETS.ember.dark[token]);
    }
    expect(l.get("--kaiju-radius-md")).toBe("0");
    expect(l.get("--kaiju-font-sans")).toMatch(/^Inter, /);
    expect(l.has("--kaiju-font-mono")).toBe(false);
    expect(d.has("--kaiju-radius-md")).toBe(false);
  });

  /** KOBE-555 (ac-2): Catalyst's stacks start with the shipped faces (app/faces.ts). */
  it("the catalyst preset sets the Outfit and JetBrains Mono stacks", () => {
    const { light, chosenDark } = blocks(brandingCss({ preset: "catalyst" }));
    const l = new Map(light);
    expect(l.get("--kaiju-font-sans")).toMatch(/^var\(--kaiju-face-outfit, Outfit\), Inter, /);
    expect(l.get("--kaiju-font-mono")).toMatch(
      /^var\(--kaiju-face-jetbrains-mono, "JetBrains Mono"\), ui-monospace, /,
    );
    expect(new Map(chosenDark).has("--kaiju-font-mono")).toBe(false);
  });

  it("a custom theme may pick the catalyst typeface", () => {
    const l = new Map(blocks(brandingCss({ ...CUSTOM, font: "catalyst" })).light);
    expect(l.get("--kaiju-font-sans")).toMatch(/^var\(--kaiju-face-outfit/);
    expect(l.get("--kaiju-font-mono")).toMatch(/^var\(--kaiju-face-jetbrains-mono/);
  });

  it("a custom accent emits the derived values over the default neutrals", () => {
    const derived = deriveAccent("#0f766e");
    const { light, chosenDark } = blocks(brandingCss(CUSTOM));
    const l = new Map(light);
    const d = new Map(chosenDark);
    for (const [m, k] of [
      [l, "light"],
      [d, "dark"],
    ] as const) {
      expect(m.get("--kaiju-brand-primary")).toBe(derived.primary[k]);
      expect(m.get("--kaiju-brand-primary-hover")).toBe(derived.primaryHover[k]);
      expect(m.get("--kaiju-brand-primary-fg")).toBe(derived.primaryFg[k]);
      expect(m.get("--ring")).toBe("var(--kaiju-brand-focus)");
      expect(m.get("--kaiju-composer-focus")).toBe("var(--kaiju-brand-focus)");
      expect(m.has("--background")).toBe(false);
      expect(m.has("--kaiju-console-bg")).toBe(false);
    }
    expect(l.get("--kaiju-brand-link")).toBe(derived.link.light);
    expect(d.get("--kaiju-brand-link")).toBe(derived.link.dark);
    expect(l.get("--kaiju-brand-focus")).toBe(derived.focus.light);
    expect(d.get("--kaiju-brand-focus")).toBe(derived.focus.dark);
    expect(l.get("--kaiju-radius-lg")).toBe("1rem");
    expect(l.get("--kaiju-font-sans")).toMatch(/^Charter, /);
    expect(l.has("--kaiju-font-mono")).toBe(false);
  });

  it("emits nothing for a value that slipped past validation", () => {
    const bad = { preset: "custom", accent: "red;}*{x:y", corners: "soft", font: "system" };
    expect(brandingCss(bad as ThemeSettings)).toBe("");
    expect(brandingCss({ preset: "neon" } as unknown as ThemeSettings)).toBe("");
  });

  describe("logo colours (KOBE-899)", () => {
    const colour = (css: string, part: "light" | "chosenDark" | "osDark") =>
      new Map(blocks(css)[part]).get("--kaiju-logo-color");

    it("emits nothing when neither colour is set", () => {
      expect(brandingCss({ preset: "default" }, ":root", { light: null, dark: null })).toBe("");
    });

    it("sets --kaiju-logo-color per scheme, the theme text where unset, even on the default preset", () => {
      const css = brandingCss({ preset: "default" }, ":root", { light: "#123456", dark: null });
      expect(colour(css, "light")).toBe("#123456");
      expect(colour(css, "chosenDark")).toBe("var(--foreground)");
      expect(colour(css, "osDark")).toBe("var(--foreground)");
      const both = brandingCss({ preset: "plum" }, ":root", { light: null, dark: "#fedcba" });
      expect(colour(both, "light")).toBe("var(--foreground)");
      expect(colour(both, "chosenDark")).toBe("#fedcba");
      expect(new Map(blocks(both).light).get("--kaiju-brand-primary")).toBe(
        PRESETS.plum.light["--kaiju-brand-primary"],
      );
    });

    it("drops a colour that is not #rrggbb", () => {
      const css = brandingCss({ preset: "default" }, ":root", {
        light: "red;}body{x:y",
        dark: "#fedcba",
      });
      expect(colour(css, "light")).toBe("var(--foreground)");
      expect(BRANDING_CSS_ALLOWED.test(css)).toBe(true);
    });
  });
});
