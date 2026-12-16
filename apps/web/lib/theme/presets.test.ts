import { contrastRatio, PRESET_IDS, PRESET_LABELS } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import {
  FACE_VARIABLES,
  FONT_STACK_VALUES,
  ICON_COLOR_LINK,
  LANE_1_VALUE,
  MONO_STACK_VALUES,
  LANE_TOKENS,
  PRESET_SCHEME_TOKENS,
  PRESETS,
  RADIUS_SCALES,
  RADIUS_TOKENS,
  SYSTEM_MONO_STACK,
  type PresetSchemeToken,
  type SchemeValues,
} from "./presets";
import { TONE_CLASS } from "../../components/admin/summary-trend";
import { TONE_TOKEN, type ChangeTone } from "../admin/trend";
import { asHex, THEME_DARK, THEME_LIGHT } from "./theme-css-source.test-helpers";

/** KOBE-500 (TH9, ac-2): the presets, `default` = theme.css exactly, every one meets the floor. */
describe("presets", () => {
  it("are the protocol's seven ids with their display names", () => {
    expect(Object.keys(PRESETS)).toEqual([...PRESET_IDS]);
    for (const id of PRESET_IDS) {
      expect(PRESETS[id].id).toBe(id);
      expect(PRESETS[id].label).toBe(PRESET_LABELS[id]);
    }
    expect(PRESET_IDS.map((id) => PRESETS[id].label)).toEqual([
      "Default",
      "Slate",
      "Forest",
      "Plum",
      "Ember",
      "Tokyo Nights",
      "Catalyst",
    ]);
  });

  /** KOBE-550: the glow, the page ambient and the shadows are preset tokens (docs/theming.md §7). */
  it("each sets the glow colour, the page ambient and the three shadows", () => {
    for (const token of [
      "--kaiju-glow-color",
      "--kaiju-page-ambient",
      "--kaiju-shadow-pop",
      "--kaiju-shadow-drawer",
      "--kaiju-shadow-panel",
    ]) {
      expect(PRESET_SCHEME_TOKENS).toContain(token);
    }
    for (const preset of Object.values(PRESETS)) {
      for (const values of [preset.light, preset.dark]) {
        expect(values["--kaiju-glow-color"]).toMatch(/^(?:color-mix\(|rgb\()/);
        expect(values["--kaiju-page-ambient"]).toMatch(/^(?:none|radial-gradient\()/);
      }
    }
  });

  it("every preset but catalyst glows in its own brand colour and keeps today's shadows", () => {
    for (const preset of Object.values(PRESETS)) {
      if (preset.id === "catalyst") continue;
      for (const values of [preset.light, preset.dark]) {
        expect(values["--kaiju-glow-color"]).toBe(
          "color-mix(in oklab, var(--kaiju-brand-primary) 28%, transparent)",
        );
        expect(values["--kaiju-page-ambient"]).toBe("none");
        expect(values["--kaiju-shadow-pop"]).toBe(THEME_LIGHT.get("--kaiju-shadow-pop"));
        expect(values["--kaiju-shadow-drawer"]).toBe(THEME_LIGHT.get("--kaiju-shadow-drawer"));
        expect(values["--kaiju-shadow-panel"]).toBe(THEME_LIGHT.get("--kaiju-shadow-panel"));
      }
    }
  });

  /** KOBE-555 (ac-2, TH10 as amended): only Catalyst names the shipped faces, over system stacks. */
  it("catalyst starts its stacks with Outfit and JetBrains Mono; the others keep system stacks", () => {
    expect(PRESETS.catalyst.font).toBe("catalyst");
    expect(FONT_STACK_VALUES.catalyst).toBe(
      `var(${FACE_VARIABLES.outfit}, Outfit), ${FONT_STACK_VALUES.grotesk}`,
    );
    expect(MONO_STACK_VALUES.catalyst).toBe(
      `var(${FACE_VARIABLES.jetbrainsMono}, "JetBrains Mono"), ${THEME_LIGHT.get("--kaiju-font-mono")}`,
    );
    const shipped = /var\(--kaiju-face-|Outfit|JetBrains/;
    for (const preset of Object.values(PRESETS)) {
      if (preset.id === "catalyst") continue;
      expect(FONT_STACK_VALUES[preset.font], preset.id).not.toMatch(shipped);
      expect(MONO_STACK_VALUES[preset.font], preset.id).toBeUndefined();
    }
    expect(PRESETS.slate.font).toBe("grotesk");
    expect(PRESETS.ember.font).toBe("grotesk");
  });

  /** KOBE-550: Catalyst's own glow (its tokens' --glow-color), glow shadows and the dark ambient. */
  it("catalyst carries Catalyst's glow, glow shadows and the Rehoboam ambient", () => {
    const { light, dark } = PRESETS.catalyst;
    expect(PRESETS.catalyst.label).toBe("Catalyst");
    expect(PRESETS.catalyst.corners).toBe("soft");
    expect(light["--kaiju-glow-color"]).toBe("rgb(25 118 210 / 30%)");
    expect(dark["--kaiju-glow-color"]).toBe("rgb(79 195 247 / 25%)");
    expect(light["--kaiju-page-ambient"]).toBe("none");
    expect(dark["--kaiju-page-ambient"]).toMatch(/^radial-gradient\(/);
    for (const values of [light, dark]) {
      for (const shadow of [
        "--kaiju-shadow-pop",
        "--kaiju-shadow-drawer",
        "--kaiju-shadow-panel",
      ] as const) {
        expect(values[shadow]).toMatch(/^0 0 \d+px var\(--kaiju-glow-color\)$/);
      }
    }
    expect(dark["--kaiju-brand-primary"]).toBe("#4fc3f7");
    expect(light["--kaiju-brand-primary"]).toBe("#1565c0");
    expect(dark["--background"]).toBe("#06080e");
  });

  /** KOBE-912: Default's light page is Catalyst's grey behind white cards; dark is unchanged. */
  it("default paints a grey light page behind white cards, panels and menus", () => {
    const { light, dark } = PRESETS.default;
    expect(light["--kaiju-page"]).toBe("#f0f2f5");
    expect(light["--kaiju-console-page"]).toBe("#f0f2f5");
    for (const surface of ["--background", "--card", "--popover"] as const) {
      expect(light[surface], surface).toBe("oklch(1 0 0)");
    }
    expect(light["--kaiju-console-bg"]).toBe("#ffffff");
    // The page tokens only name a colour of their own where they differ from the surface.
    expect(dark["--kaiju-page"]).toBe("var(--background)");
    expect(dark["--kaiju-console-page"]).toBe("var(--kaiju-console-bg)");
    for (const preset of Object.values(PRESETS)) {
      if (preset.id === "default") continue;
      for (const values of [preset.light, preset.dark]) {
        expect(values["--kaiju-page"], preset.id).toBe("var(--background)");
        expect(values["--kaiju-console-page"], preset.id).toBe("var(--kaiju-console-bg)");
      }
    }
  });

  /** KOBE-912: the icon colour is the link blue in Default and Catalyst, unset elsewhere. */
  it("default and catalyst colour icons with their link; the others leave icons as they were", () => {
    expect(ICON_COLOR_LINK).toBe("var(--kaiju-brand-link)");
    for (const id of ["default", "catalyst"] as const) {
      for (const values of [PRESETS[id].light, PRESETS[id].dark]) {
        expect(values["--kaiju-icon-color"], id).toBe(ICON_COLOR_LINK);
      }
    }
    expect(PRESETS.default.light["--kaiju-brand-link"]).toBe("#2449c7");
    expect(PRESETS.default.dark["--kaiju-brand-link"]).toBe("#8fa8ff");
    expect(PRESETS.catalyst.light["--kaiju-brand-link"]).toBe("#1565c0");
    expect(PRESETS.catalyst.dark["--kaiju-brand-link"]).toBe("#4fc3f7");
    for (const preset of Object.values(PRESETS)) {
      if (preset.id === "default" || preset.id === "catalyst") continue;
      for (const values of [preset.light, preset.dark]) {
        expect(values["--kaiju-icon-color"], preset.id).toBe("initial");
      }
    }
  });

  it("each sets every preset token in both schemes, with CSS-safe values only", () => {
    for (const preset of Object.values(PRESETS)) {
      for (const values of [preset.light, preset.dark]) {
        expect(Object.keys(values).sort()).toEqual([...PRESET_SCHEME_TOKENS].sort());
        for (const value of Object.values(values)) expect(value).toMatch(/^[\w\s#.,%/()-]+$/);
      }
    }
  });

  it("default reproduces app/theme.css byte for byte", () => {
    const preset = PRESETS.default;
    for (const token of PRESET_SCHEME_TOKENS) {
      expect(preset.light[token], `light ${token}`).toBe(THEME_LIGHT.get(token));
      expect(preset.dark[token], `dark ${token}`).toBe(THEME_DARK.get(token));
    }
    expect(FONT_STACK_VALUES[preset.font]).toBe(THEME_LIGHT.get("--kaiju-font-sans"));
    expect(MONO_STACK_VALUES[preset.font]).toBeUndefined();
    expect(SYSTEM_MONO_STACK).toBe(THEME_LIGHT.get("--kaiju-font-mono"));
    expect(Object.keys(MONO_STACK_VALUES)).toEqual(["catalyst"]);
    for (const token of RADIUS_TOKENS) {
      expect(RADIUS_SCALES[preset.corners][token], token).toBe(THEME_LIGHT.get(token));
    }
  });

  it("font stacks and radius scales are the catalogue's (docs/theming.md §5, §6)", () => {
    expect(FONT_STACK_VALUES.system).toBe(
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
    );
    expect(FONT_STACK_VALUES.humanist).toBe(
      'Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", source-sans-pro, sans-serif',
    );
    expect(FONT_STACK_VALUES.grotesk).toBe(
      'Inter, Roboto, "Helvetica Neue", "Arial Nova", "Nimbus Sans", Arial, sans-serif',
    );
    expect(FONT_STACK_VALUES.serif).toBe(
      'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif',
    );
    expect(FONT_STACK_VALUES.catalyst).toBe(
      'var(--kaiju-face-outfit, Outfit), Inter, Roboto, "Helvetica Neue", "Arial Nova", "Nimbus Sans", Arial, sans-serif',
    );
    expect(MONO_STACK_VALUES.catalyst).toBe(
      'var(--kaiju-face-jetbrains-mono, "JetBrains Mono"), ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    );
    expect(Object.values(RADIUS_SCALES.sharp)).toEqual(["0", "0", "0", "0", "0"]);
    expect(Object.values(RADIUS_SCALES.round)).toEqual([
      "0.5rem",
      "0.75rem",
      "1rem",
      "1.25rem",
      "9999px",
    ]);
  });
});

/** The fixed colours (§4.4) a preset's surfaces must keep readable (rule 5). */
const FIXED_TEXT = [
  "--kaiju-status-running",
  "--kaiju-status-attention",
  "--kaiju-status-failed",
  "--kaiju-status-done",
  "--kaiju-status-idle",
  "--admin-danger",
  "--kaiju-tool-badge",
] as const;

const PAGES = [
  "--kaiju-page",
  "--kaiju-console-page",
  "--background",
  "--card",
  "--popover",
  "--muted",
  "--kaiju-console-bg",
  "--kaiju-console-panel",
] as const satisfies readonly PresetSchemeToken[];

/** Contrast failures of one scheme against docs/theming.md §8 (rules 1-5). */
function floorFailures(id: string, values: SchemeValues, fixed: ReadonlyMap<string, string>) {
  const failures: string[] = [];
  const hex = (token: string): string | null => {
    const value = (values as Record<string, string>)[token] ?? fixed.get(token) ?? "";
    // An unset icon colour (`initial`): each icon keeps its context's colour, the text or muted
    // text, so the darker-contrast of the two is measured (rule 7).
    if (value === "initial") return hex("--muted-foreground");
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    return ref ? hex(ref[1] as string) : asHex(value);
  };
  const need = (fg: string, bg: string, min: number) => {
    const a = hex(fg);
    const b = hex(bg);
    if (a === null || b === null)
      throw new Error(`${id}: ${fg} or ${bg} is not a measurable colour`);
    const ratio = contrastRatio(a, b);
    if (ratio < min) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)} < ${min}`);
  };
  // 1. Body and muted text on page, panel and card.
  for (const bg of PAGES) need("--foreground", bg, 4.5);
  for (const bg of ["--kaiju-page", "--background", "--card", "--popover"]) {
    need("--muted-foreground", bg, 4.5);
  }
  for (const bg of ["--kaiju-console-page", "--kaiju-console-bg", "--kaiju-console-panel"]) {
    need("--kaiju-console-fg", bg, 4.5);
    need("--kaiju-console-muted", bg, 4.5);
  }
  need("--primary-foreground", "--primary", 4.5);
  need("--secondary-foreground", "--secondary", 4.5);
  need("--accent-foreground", "--accent", 4.5);
  // 2. Links on page and panel.
  for (const bg of PAGES) need("--kaiju-brand-link", bg, 4.5);
  // 3. Text on the primary fill and its hover (default's hover is a color-mix over the fill,
  //    measured by app/theme-css.test.ts).
  need("--kaiju-brand-primary-fg", "--kaiju-brand-primary", 4.5);
  if (hex("--kaiju-brand-primary-hover") !== null) {
    need("--kaiju-brand-primary-fg", "--kaiju-brand-primary-hover", 4.5);
  }
  // 4. Focus outlines and control borders: 3:1 (WCAG 1.4.11). Default's chat ring stays today's
  //    neutral grey (docs/theming.md §4.2), so only the themed presets are held to it.
  const outlines = [
    "--kaiju-brand-focus",
    "--kaiju-composer-focus",
    ...(id === "default" ? [] : ["--ring"]),
  ];
  for (const outline of outlines) for (const bg of PAGES) need(outline, bg, 3);
  for (const bg of ["--kaiju-console-page", "--kaiju-console-bg", "--kaiju-console-panel"]) {
    need("--kaiju-console-control-border", bg, 3);
  }
  // 5. The fixed status, danger and tool colours on the retinted surfaces.
  for (const fg of FIXED_TEXT) for (const bg of PAGES) need(fg, bg, 4.5);
  // 6. The Conversation tree's lane colours (CT7): lines and nodes, 3:1 on every page and panel.
  for (const lane of LANE_TOKENS) for (const bg of PAGES) need(lane, bg, 3);
  // 7. Icons (KOBE-912): the icon colour, 3:1 on every page and panel (WCAG 1.4.11); unset, the
  //    text and muted text it falls back to.
  for (const bg of PAGES) {
    need("--kaiju-icon-color", bg, 3);
    if ((values as Record<string, string>)["--kaiju-icon-color"] === "initial") {
      need("--foreground", bg, 3);
    }
  }
  return failures;
}

describe("the contrast floor (docs/theming.md §8)", () => {
  it.each(PRESET_IDS)("%s meets it in light and dark", (id) => {
    const preset = PRESETS[id];
    expect(floorFailures(id, preset.light, THEME_LIGHT), "light").toEqual([]);
    expect(floorFailures(id, preset.dark, THEME_DARK), "dark").toEqual([]);
  });
});

/** KOBE-545 (CT7, ac-4): eight lane colours per preset and scheme, lane 1 the accent. */
describe("lane colours", () => {
  const resolved = (values: SchemeValues, token: PresetSchemeToken): string => {
    const value = values[token];
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    return ref ? resolved(values, ref[1] as PresetSchemeToken) : value;
  };

  it.each(PRESET_IDS)("%s defines --kaiju-lane-1..8 in light and dark, lane 1 the link", (id) => {
    for (const values of [PRESETS[id].light, PRESETS[id].dark]) {
      expect(values["--kaiju-lane-1"]).toBe(LANE_1_VALUE);
      const colours = LANE_TOKENS.map((t) => resolved(values, t));
      for (const c of colours) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(new Set(colours).size, "eight distinct colours").toBe(8);
    }
  });

  it("lanes 2-8 are the preset's own, not one shared palette", () => {
    const palettes = PRESET_IDS.map((id) =>
      LANE_TOKENS.slice(1)
        .map((t) => PRESETS[id].light[t])
        .join(" "),
    );
    expect(new Set(palettes).size).toBe(PRESET_IDS.length);
  });
});

/** KOBE-1009: the good and bad change colours on the console tiles, in every preset and scheme. */
describe("the console trend change colours", () => {
  const surfaces = ["--kaiju-console-bg", "--kaiju-console-panel", "--kaiju-console-page"] as const;
  const colour = (values: SchemeValues, fixed: ReadonlyMap<string, string>, token: string) => {
    const read = (t: string): string | null => {
      const v = (values as Record<string, string>)[t] ?? fixed.get(t) ?? "";
      const ref = /^var\((--[\w-]+)\)$/.exec(v);
      return ref ? read(ref[1] as string) : asHex(v);
    };
    return read(token);
  };

  it.each(PRESET_IDS)("%s: text on the tile surfaces is at least 4.5:1", (id) => {
    for (const [scheme, values, fixed] of [
      ["light", PRESETS[id].light, THEME_LIGHT],
      ["dark", PRESETS[id].dark, THEME_DARK],
    ] as const) {
      for (const tone of Object.keys(TONE_TOKEN) as ChangeTone[]) {
        for (const surface of surfaces) {
          const fg = colour(values, fixed, TONE_TOKEN[tone]);
          const bg = colour(values, fixed, surface);
          expect(fg, `${id} ${scheme} ${tone}`).not.toBeNull();
          expect(bg, `${id} ${scheme} ${surface}`).not.toBeNull();
          const ratio = contrastRatio(fg as string, bg as string);
          expect(ratio, `${id} ${scheme}: ${tone} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("good is the running colour and bad the failed colour, the classes the badge uses", () => {
    for (const tone of Object.keys(TONE_TOKEN) as ChangeTone[]) {
      const name = TONE_TOKEN[tone].replace(/^--kaiju-/, "").replace(/^console-/, "console-");
      expect(TONE_CLASS[tone], tone).toBe(`text-${name}`);
    }
  });
});
