import {
  ACCENT_PATTERN,
  BRANDING_SETTING_KEYS,
  DEFAULT_APP_NAME,
  DEFAULT_LOGO_THEME_COLOR,
  DEFAULT_SHOW_NAME,
  DEFAULT_THEME,
  appNameSchema,
  themeSettingsSchema,
  type LogoColors,
  type ThemeSettings,
} from "@kaiju/protocol";
import { eq, inArray, siteSettings, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { logger } from "../logger.js";

/**
 * The branding's `site_settings` keys (§4.1): the name, whether the header shows it, the theme,
 * whether the logo takes the theme colour (KOBE-562) and its light/dark colours (KOBE-899).
 * An unreadable stored value falls back to the default and is logged, never a failed request.
 */

export interface BrandingSettings {
  readonly appName: string;
  readonly showName: boolean;
  readonly theme: ThemeSettings;
  readonly logoThemeColor: boolean;
  /** The themed logo's colour per scheme; null is the theme's text colour (KOBE-899). */
  readonly logoColors: LogoColors;
}

export const BRANDING_KEYS = [
  BRANDING_SETTING_KEYS.appName,
  BRANDING_SETTING_KEYS.showName,
  BRANDING_SETTING_KEYS.theme,
  BRANDING_SETTING_KEYS.logoThemeColor,
  BRANDING_SETTING_KEYS.logoColorLight,
  BRANDING_SETTING_KEYS.logoColorDark,
] as const;

function fallback<T>(key: string, value: T): T {
  logger.warn({ key }, "unreadable branding setting; using the default");
  return value;
}

function parseAppName(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_APP_NAME;
  const parsed = appNameSchema.safeParse(raw);
  return parsed.success ? parsed.data : fallback(BRANDING_SETTING_KEYS.appName, DEFAULT_APP_NAME);
}

function parseFlag(key: string, fallbackValue: boolean, raw: string | undefined): boolean {
  if (raw === undefined) return fallbackValue;
  if (raw === "true" || raw === "false") return raw === "true";
  return fallback(key, fallbackValue);
}

function parseColour(key: string, raw: string | undefined): string | null {
  if (raw === undefined) return null;
  return ACCENT_PATTERN.test(raw) ? raw : fallback(key, null);
}

function parseTheme(raw: string | undefined): ThemeSettings {
  if (raw === undefined) return DEFAULT_THEME;
  try {
    const parsed = themeSettingsSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // falls through
  }
  return fallback(BRANDING_SETTING_KEYS.theme, DEFAULT_THEME);
}

/** The settings, each defaulted when unset or unreadable. */
export async function readBrandingSettings(db: KaijuDb | KaijuTx): Promise<BrandingSettings> {
  const rows = await db
    .select({ key: siteSettings.key, value: siteSettings.value })
    .from(siteSettings)
    .where(inArray(siteSettings.key, [...BRANDING_KEYS]));
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  return {
    appName: parseAppName(value(BRANDING_SETTING_KEYS.appName)),
    showName: parseFlag(
      BRANDING_SETTING_KEYS.showName,
      DEFAULT_SHOW_NAME,
      value(BRANDING_SETTING_KEYS.showName),
    ),
    theme: parseTheme(value(BRANDING_SETTING_KEYS.theme)),
    logoThemeColor: parseFlag(
      BRANDING_SETTING_KEYS.logoThemeColor,
      DEFAULT_LOGO_THEME_COLOR,
      value(BRANDING_SETTING_KEYS.logoThemeColor),
    ),
    logoColors: {
      light: parseColour(
        BRANDING_SETTING_KEYS.logoColorLight,
        value(BRANDING_SETTING_KEYS.logoColorLight),
      ),
      dark: parseColour(
        BRANDING_SETTING_KEYS.logoColorDark,
        value(BRANDING_SETTING_KEYS.logoColorDark),
      ),
    },
  };
}

/** The configured app name (mail, titles), "Kaiju" when unset or unreadable. */
export async function readAppName(db: KaijuDb | KaijuTx): Promise<string> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, BRANDING_SETTING_KEYS.appName));
  return parseAppName(row?.value);
}

/** The audit label of a theme (TH12): `theme:<preset>` or `theme:custom <accent>`. */
export function themeLabel(theme: ThemeSettings): string {
  return theme.preset === "custom" ? `theme:custom ${theme.accent}` : `theme:${theme.preset}`;
}

/** Removes one setting (back to its default). */
export async function clearSetting(tx: KaijuTx, key: string): Promise<void> {
  await tx.delete(siteSettings).where(eq(siteSettings.key, key));
}

/** Writes one setting (insert or update). */
export async function storeSetting(tx: KaijuTx, key: string, value: string): Promise<void> {
  await tx
    .insert(siteSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}
