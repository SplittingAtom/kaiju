import { DEFAULT_SURFACES, NON_TEXT_CONTRAST_MIN, type FloorFailure } from "./accent.js";
import { contrastRatio } from "./colour.js";

/**
 * The logo's own colours (KOBE-899, docs/theming.md §2): with "Logo takes the theme colour" on, an
 * SVG logo is drawn in the theme's text colour unless the admin picks a colour for the light and
 * for the dark theme. A picked colour must stand out from that scheme's bar (WCAG 1.4.11, 3:1),
 * measured on the default surfaces like the accent's floor (accent.ts): the bar sits on the page
 * or the panel. The Appearance page also uses it to warn about an uploaded logo's own colour.
 */

export type LogoScheme = "light" | "dark";

/** A colour per scheme, `#rrggbb`, or null for the theme's text colour. */
export interface LogoColours {
  readonly light: string | null;
  readonly dark: string | null;
}

/** The backgrounds a logo is measured against, per scheme. */
export const LOGO_BAR_BACKGROUNDS: Readonly<Record<LogoScheme, readonly string[]>> = Object.freeze({
  light: Object.freeze([DEFAULT_SURFACES.light.page, DEFAULT_SURFACES.light.panel]),
  dark: Object.freeze([DEFAULT_SURFACES.dark.page, DEFAULT_SURFACES.dark.panel]),
});

export const LOGO_CONTRAST_MIN = NON_TEXT_CONTRAST_MIN;

/** The lowest contrast of `colour` on the scheme's bar backgrounds. */
export function logoContrast(colour: string, scheme: LogoScheme): number {
  return Math.min(...LOGO_BAR_BACKGROUNDS[scheme].map((bg) => contrastRatio(colour, bg)));
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The picked colours under 3:1 on their scheme's bar (rule `logo_on_bar`); unset ones pass. */
export function checkLogoColours(colours: LogoColours): FloorFailure[] {
  const failures: FloorFailure[] = [];
  for (const scheme of ["light", "dark"] as const) {
    const colour = colours[scheme];
    if (colour === null) continue;
    const ratio = logoContrast(colour, scheme);
    if (ratio < LOGO_CONTRAST_MIN) {
      failures.push({
        rule: "logo_on_bar",
        scheme,
        ratio: round2(ratio),
        required: LOGO_CONTRAST_MIN,
      });
    }
  }
  return failures;
}
