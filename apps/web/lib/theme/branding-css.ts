import {
  ACCENT_PATTERN,
  deriveAccent,
  type FontStack,
  type LogoColors,
  type ThemeSettings,
} from "@kaiju/protocol";
import {
  FONT_STACK_VALUES,
  MONO_STACK_VALUES,
  PRESET_SCHEME_TOKENS,
  PRESETS,
  RADIUS_SCALES,
  RADIUS_TOKENS,
} from "./presets";

/**
 * The site theme as CSS (theming plan TH5, §4.3): token declarations only, in theme.css's three
 * blocks (the light values on `scope`, the chosen-dark block and the OS-dark block, identical), for
 * the root layout's nonced `<style>` and the Appearance preview (`brandingCss(theme, "#preview")`).
 *
 * Nothing here is free text (TH2, security review §7): presets are constants, a custom theme's
 * accent is a validated `#rrggbb` turned into hex by deriveAccent(), corners and typeface pick from
 * closed tables. The output is checked against {@link BRANDING_CSS_ALLOWED} before it is returned,
 * and anything else yields "" (the defaults). `{ preset: "default" }` is theme.css itself, so it
 * returns "" too: with nothing configured the page is exactly today's.
 *
 * Declared: the brand tokens, the radius scale, the sans stack and (catalyst only) the mono stack; a preset adds its neutral
 * sets; both point the chat's `--ring` and the composer's outline at the brand focus (TH3).
 * With a logo colour set (KOBE-899), `--kaiju-logo-color` per scheme (the themed logo's colour,
 * brand.module.css): the colour, or `var(--foreground)` for the scheme left unset.
 */

/** Every character the output may contain (the plan's allow-list, §4.3). */
export const BRANDING_CSS_ALLOWED = /^[\s\w:;{}()#.,%/@"=[\]-]*$/;

/** `:root`, or an element id (the Appearance preview roots). */
const SCOPE = /^(?::root|#[A-Za-z][\w-]*)$/;

type Declarations = readonly (readonly [string, string])[];

const rule = (selector: string, decls: Declarations): string =>
  `${selector} {\n${decls.map(([name, value]) => `  ${name}: ${value};\n`).join("")}}\n`;

function render(scope: string, light: Declarations, dark: Declarations): string {
  const darkBody = rule(`${scope}[data-theme="dark"]`, dark);
  const osDark = rule(`${scope}:not([data-theme="light"])`, dark)
    .split("\n")
    .map((line) => (line === "" ? line : `  ${line}`))
    .join("\n");
  return `${rule(scope, light)}${darkBody}@media (prefers-color-scheme: dark) {\n${osDark}}\n`;
}

/** `--kaiju-font-mono` only for a typeface that changes it (catalyst); else theme.css's stands. */
function monoStack(font: FontStack): Declarations {
  const value = MONO_STACK_VALUES[font];
  return value === undefined ? [] : [["--kaiju-font-mono", value]];
}

function shape(theme: ThemeSettings): { light: Declarations; dark: Declarations } | null {
  if (theme.preset === "default") return null;
  if (theme.preset === "custom") {
    if (!ACCENT_PATTERN.test(theme.accent)) return null;
    const d = deriveAccent(theme.accent);
    const scheme = (k: "light" | "dark"): Declarations => [
      ["--kaiju-brand-primary", d.primary[k]],
      ["--kaiju-brand-primary-hover", d.primaryHover[k]],
      ["--kaiju-brand-primary-fg", d.primaryFg[k]],
      ["--kaiju-brand-link", d.link[k]],
      ["--kaiju-brand-focus", d.focus[k]],
      ["--ring", "var(--kaiju-brand-focus)"],
      ["--kaiju-composer-focus", "var(--kaiju-brand-focus)"],
    ];
    return {
      light: [
        ...scheme("light"),
        ...RADIUS_TOKENS.map((t) => [t, RADIUS_SCALES[theme.corners][t]] as const),
        ["--kaiju-font-sans", FONT_STACK_VALUES[theme.font]],
        ...monoStack(theme.font),
      ],
      dark: scheme("dark"),
    };
  }
  const preset = PRESETS[theme.preset];
  if (preset === undefined) return null;
  return {
    light: [
      ...PRESET_SCHEME_TOKENS.map((t) => [t, preset.light[t]] as const),
      ...RADIUS_TOKENS.map((t) => [t, RADIUS_SCALES[preset.corners][t]] as const),
      ["--kaiju-font-sans", FONT_STACK_VALUES[preset.font]],
      ...monoStack(preset.font),
    ],
    dark: PRESET_SCHEME_TOKENS.map((t) => [t, preset.dark[t]] as const),
  };
}

/** The theme text colour: what the themed logo takes with no colour of its own. */
export const LOGO_COLOR_DEFAULT = "var(--foreground)";

const logoColor = (c: string | null): string =>
  c !== null && ACCENT_PATTERN.test(c) ? c : LOGO_COLOR_DEFAULT;

/** `--kaiju-logo-color` per scheme, or null when neither is set (theme.css's fallback stands). */
export function logoColorDecls(
  colours: LogoColors | undefined,
): { light: Declarations; dark: Declarations } | null {
  if (colours === undefined || (colours.light === null && colours.dark === null)) return null;
  return {
    light: [["--kaiju-logo-color", logoColor(colours.light)]],
    dark: [["--kaiju-logo-color", logoColor(colours.dark)]],
  };
}

export function brandingCss(
  theme: ThemeSettings,
  scope = ":root",
  logoColors?: LogoColors,
): string {
  if (!SCOPE.test(scope))
    throw new Error(`brandingCss: unsupported scope ${JSON.stringify(scope)}`);
  const themed = shape(theme);
  const logo = logoColorDecls(logoColors);
  if (themed === null && logo === null) return "";
  const blocks = {
    light: [...(themed?.light ?? []), ...(logo?.light ?? [])],
    dark: [...(themed?.dark ?? []), ...(logo?.dark ?? [])],
  };
  const css = render(scope, blocks.light, blocks.dark);
  return BRANDING_CSS_ALLOWED.test(css) ? css : "";
}
