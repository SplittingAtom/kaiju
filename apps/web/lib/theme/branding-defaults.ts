import {
  DEFAULT_APP_NAME,
  DEFAULT_LOGO_COLORS,
  DEFAULT_LOGO_THEME_COLOR,
  DEFAULT_SHOW_NAME,
  DEFAULT_THEME,
  type SiteBranding,
} from "@kaiju/protocol";

/**
 * The built-in branding (theming plan §4.3): what every page shows with nothing configured, or
 * when the server cannot be reached. Plain data, safe for client and server modules alike.
 */
export const DEFAULT_BRANDING: SiteBranding = Object.freeze({
  appName: DEFAULT_APP_NAME,
  showName: DEFAULT_SHOW_NAME,
  logo: null,
  favicon: null,
  theme: DEFAULT_THEME,
  logoThemeColor: DEFAULT_LOGO_THEME_COLOR,
  logoColors: DEFAULT_LOGO_COLORS,
});
