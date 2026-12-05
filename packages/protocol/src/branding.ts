import { z } from "zod";

/**
 * Site branding (theming plan T1, KOBE-497; decisions TH1-TH12 in docs/specs/theming.md):
 * one site-wide name, logo (+ optional dark logo), favicon and style. No raw CSS (TH2): a theme
 * is a preset id, or a custom accent with corners and typeface, each from a closed list.
 *
 * Stored in `site_settings` (`branding.app_name`: the trimmed name; `branding.theme`: JSON per
 * {@link themeSettingsSchema}) and the `site_branding_assets` table (the files, TH7). An unreadable
 * stored value falls back to the default and is logged, never a failed page.
 */

/** The `site_settings` keys of the branding (§4.1). */
export const BRANDING_SETTING_KEYS = {
  appName: "branding.app_name",
  theme: "branding.theme",
  /** `"true"`/`"false"`: whether the header shows the name next to the logo (default true). */
  showName: "branding.show_name",
  /**
   * `"true"`/`"false"` (KOBE-562): an SVG logo is inlined in `currentColor` and takes the theme's
   * colours, and an SVG favicon follows the browser's scheme (default false: uploads as uploaded).
   */
  logoThemeColor: "branding.logo_theme_color",
  /**
   * `#rrggbb` (KOBE-899): the themed logo's colour in the light and the dark theme; unset is the
   * theme's text colour. Refused under 3:1 on that scheme's bar (theme/logo.ts).
   */
  logoColorLight: "branding.logo_color_light",
  logoColorDark: "branding.logo_color_dark",
} as const;

/** Whether the header shows the app name by default (`branding.show_name` unset). */
export const DEFAULT_SHOW_NAME = true;

/** Whether the logo takes the theme colour by default (`branding.logo_theme_color` unset). */
export const DEFAULT_LOGO_THEME_COLOR = false;

/**
 * Shipped presets (TH9, Chris 2026-10-28); `default` is today's neutral look and the default.
 * `catalyst` (KOBE-550, Chris 2026-11-06) carries the Catalyst query tool's palette and glow.
 */
export const PRESET_IDS = [
  "default",
  "slate",
  "forest",
  "plum",
  "ember",
  "tokyo-nights",
  "catalyst",
] as const;
export type PresetId = (typeof PRESET_IDS)[number];

/** Display names of the presets (TH9). */
export const PRESET_LABELS: Readonly<Record<PresetId, string>> = {
  default: "Default",
  slate: "Slate",
  forest: "Forest",
  plum: "Plum",
  ember: "Ember",
  "tokyo-nights": "Tokyo Nights",
  catalyst: "Catalyst",
};

/** Radius scales (TH11); `soft` is today's. */
export const CORNER_STYLES = ["sharp", "soft", "round"] as const;
export type CornerStyle = (typeof CORNER_STYLES)[number];

/**
 * Typefaces (TH10): system font stacks, `system` is today's `system-ui`; `catalyst` starts with the
 * shipped Outfit and JetBrains Mono faces over system fallbacks (TH10 as amended, KOBE-555).
 */
export const FONT_STACKS = ["system", "humanist", "grotesk", "serif", "catalyst"] as const;
export type FontStack = (typeof FONT_STACKS)[number];

/** An accent colour: `#rrggbb`, lowercase hex only (it is written into CSS, so nothing else). */
export const ACCENT_PATTERN = /^#[0-9a-f]{6}$/;

export const presetIdSchema = z.enum(PRESET_IDS);

export const themeSettingsSchema = z.discriminatedUnion("preset", [
  z.strictObject({ preset: presetIdSchema }),
  z.strictObject({
    preset: z.literal("custom"),
    accent: z.string().regex(ACCENT_PATTERN),
    corners: z.enum(CORNER_STYLES),
    font: z.enum(FONT_STACKS),
  }),
]);
export type ThemeSettings = z.infer<typeof themeSettingsSchema>;
export type CustomThemeSettings = Extract<ThemeSettings, { preset: "custom" }>;

export const DEFAULT_THEME: ThemeSettings = Object.freeze({ preset: "default" });

/** The app name's bounds in characters (code points), after trimming (§4.1). */
export const APP_NAME_MIN_LENGTH = 1;
export const APP_NAME_MAX_LENGTH = 40;
export const DEFAULT_APP_NAME = "Kaiju";

const codePoints = (s: string): number => [...s].length;

/**
 * The app name: plain text, trimmed, 1-40 characters; no control (Cc), format (Cf: bidi overrides,
 * zero-width joiners) or line/paragraph separator characters.
 */
export const appNameSchema = z
  .string()
  .trim()
  .refine((s) => codePoints(s) >= APP_NAME_MIN_LENGTH && codePoints(s) <= APP_NAME_MAX_LENGTH, {
    message: `The name must be ${APP_NAME_MIN_LENGTH} to ${APP_NAME_MAX_LENGTH} characters`,
  })
  .refine((s) => /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u.test(s), {
    message: "The name must be plain text on one line",
  });

/** Kinds of branding files (`site_branding_assets.kind`). */
export const BRANDING_ASSET_KINDS = ["logo", "logo_dark", "favicon"] as const;
export type BrandingAssetKind = (typeof BRANDING_ASSET_KINDS)[number];
export const brandingAssetKindSchema = z.enum(BRANDING_ASSET_KINDS);

const KIB = 1024;
/** Upload caps per kind in bytes (TH7). */
export const BRANDING_ASSET_MAX_BYTES: Readonly<Record<BrandingAssetKind, number>> = {
  logo: 512 * KIB,
  logo_dark: 512 * KIB,
  favicon: 256 * KIB,
};
/** Content types the server stores per kind (detected from the bytes, TH8; mirrors the DB check). */
export const BRANDING_ASSET_CONTENT_TYPES = {
  logo: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
  logo_dark: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
  favicon: ["image/png", "image/svg+xml", "image/x-icon"],
} as const satisfies Readonly<Record<BrandingAssetKind, readonly string[]>>;
export type BrandingAssetContentType =
  (typeof BRANDING_ASSET_CONTENT_TYPES)[BrandingAssetKind][number];
/** The longest side a raster asset may have, in pixels. */
export const BRANDING_ASSET_MAX_SIDE_PX = 4096;

/** An asset URL as the server builds it (`/v1/site/branding/assets/<kind>?v=<sha256>`). */
const assetUrl = z.string().min(1).max(2048);
/** A logo colour per scheme (KOBE-899): `#rrggbb`, or null for the theme's text colour. */
export const logoColorsSchema = z.strictObject({
  light: z.string().regex(ACCENT_PATTERN).nullable(),
  dark: z.string().regex(ACCENT_PATTERN).nullable(),
});
export type LogoColors = z.infer<typeof logoColorsSchema>;

/** The theme's text colour in both schemes (`branding.logo_color_*` unset). */
export const DEFAULT_LOGO_COLORS: LogoColors = Object.freeze({ light: null, dark: null });

/**
 * What the server read from an SVG logo's paints (KOBE-899), so the Appearance page can suggest
 * "Logo takes the theme colour" and warn about a colour that is hard to see in one theme.
 */
export const logoPaintSchema = z.strictObject({
  /** Every fill and stroke is the same colour (or there are none: the default black). */
  oneColour: z.boolean(),
  /** That colour as `#rrggbb` when the server could read it; null otherwise. */
  colour: z.string().regex(ACCENT_PATTERN).nullable(),
  /** A filled shape covers the whole image (a background, which recolouring would fill too). */
  background: z.boolean(),
});
export type LogoPaint = z.infer<typeof logoPaintSchema>;

/** A raster asset's side in pixels. */
const assetSide = z.number().int().positive().max(BRANDING_ASSET_MAX_SIDE_PX);

/** `GET /v1/site/branding` (public, TH6): what every page needs for its first paint. */
export const siteBrandingSchema = z.strictObject({
  appName: appNameSchema,
  showName: z.boolean(),
  logo: z
    .strictObject({
      url: assetUrl,
      dark: assetUrl.optional(),
      /** The logo's pixel size (raster only), so the page can reserve its space (KOBE-500). */
      width: assetSide.optional(),
      height: assetSide.optional(),
      /** The dark logo's pixel size, likewise. */
      darkWidth: assetSide.optional(),
      darkHeight: assetSide.optional(),
      /**
       * The inline-safe variant of an SVG logo (KOBE-562), set only while `logoThemeColor` is on:
       * the one form of the upload the web may insert into the page. Then `dark` is left out.
       */
      inline: assetUrl.optional(),
      /** An SVG logo's paints (KOBE-899), whether or not it takes the theme colour. */
      paint: logoPaintSchema.optional(),
    })
    .nullable(),
  favicon: assetUrl.nullable(),
  theme: themeSettingsSchema,
  /** `branding.logo_theme_color` (KOBE-562); a server that predates it means off. */
  logoThemeColor: z.boolean().default(DEFAULT_LOGO_THEME_COLOR),
  /** `branding.logo_color_light` / `_dark` (KOBE-899); a server that predates them means none. */
  logoColors: logoColorsSchema.default(DEFAULT_LOGO_COLORS),
});
export type SiteBranding = z.infer<typeof siteBrandingSchema>;
