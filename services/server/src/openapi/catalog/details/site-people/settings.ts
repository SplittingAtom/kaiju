import { KAIJU_MCP_MODES } from "@kaiju/db";
import { siteBrandingSchema } from "@kaiju/protocol";
import { settingsSchema } from "../../../../routes/site-settings.js";
import { testOverrideInput } from "../../../../system-health/test-override.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str } from "../../json.js";
import { SiteSessions } from ".././session-usage.js";
import { isolation } from "./shared.js";

// --- Settings, branding, isolation ------------------------------------------------------

const SiteSettings = untyped(
  "SiteSettings",
  obj({
    requireTwoFactor: bool,
    auditPiiRetentionHours: int,
    kaijuMcpMode: oneOfStrings(...KAIJU_MCP_MODES),
    kaijuReadsPerMinute: int,
    kaijuWritesPerHour: int,
    gitConnectionsEnabled: bool,
    gitAllowedHosts: arr(str),
    fileVersionKeepVersions: int,
    fileVersionKeepDays: int,
    smartStartersAllowed: bool,
    contextStartersAllowed: bool,
    skillsSetupMode: bool,
    skillsSetupModeUntil: nullable(dateTime),
  }),
);

const Branding = named("SiteBranding", siteBrandingSchema);

const BRANDING_FILE =
  "The site branding after the change. A wrong image type answers 415, a wrong size 422.";

const Isolation = untyped("SiteIsolationStatus", isolation);

// KOBE-931: the System health page.
const HEALTH_STATUS = oneOfStrings("green", "yellow", "red", "unknown", "not_configured");

const HEALTH_SUMMARY = oneOfStrings("green", "yellow", "red", "unknown");

const HEALTH_CARD = oneOfStrings("compute", "storage", "database", "services", "security");

const SystemHealth = untyped(
  "SystemHealth",
  obj({
    status: HEALTH_SUMMARY,
    checkedAt: nullable(dateTime),
    cards: arr(
      obj({
        id: HEALTH_CARD,
        title: str,
        status: HEALTH_SUMMARY,
        summary: str,
        checkedAt: nullable(dateTime),
      }),
    ),
    checks: arr(
      obj({
        id: str,
        title: str,
        card: HEALTH_CARD,
        status: HEALTH_STATUS,
        label: str,
        value: nullable(str),
        threshold: nullable(str),
        href: nullable(str),
        docs: str,
        checkedAt: nullable(dateTime),
        changedAt: nullable(dateTime),
        history: arr(nullable(HEALTH_STATUS)),
      }),
    ),
    history: obj({ start: dateTime, cellMinutes: int }),
    refreshSeconds: int,
    "testOverride?": nullable(obj({ checks: arr(str), expiresAt: dateTime })),
    "refreshed?": bool,
  }),
);

const SystemHealthDetails = untyped(
  "SystemHealthDetails",
  obj({ nodes: obj({ available: bool }), services: obj({ available: bool }) }),
);

// KOBE-811: install checks for the Site console overview (one check today).
const SiteHealth = untyped(
  "SiteHealth",
  obj({
    checks: arr({
      oneOf: [
        obj({
          id: oneOfStrings("ingress_rate_limit"),
          level: oneOfStrings("ok"),
          state: oneOfStrings("configured"),
          source: oneOfStrings("chart", "external"),
        }),
        obj({
          id: oneOfStrings("ingress_rate_limit"),
          level: oneOfStrings("info"),
          state: oneOfStrings("none", "unknown"),
          docs: str,
        }),
      ],
    }),
  }),
);

export const settingsDetails: Readonly<Record<string, CatalogDetail>> = {
  // Settings, branding, isolation
  "get /v1/site/settings": { response: SiteSettings },

  "put /v1/site/settings": {
    body: named("SiteSettingsBody", settingsSchema),
    response: SiteSettings,
  },

  "delete /v1/site/branding/assets/{kind}": {
    response: Branding,
    responseDescription: "The site branding after the change.",
    errors: ["404"],
  },

  "put /v1/site/branding/assets/{kind}": {
    body: null,
    multipart: {
      file: { type: "string", format: "binary", description: "One file part (any field name)." },
    },
    response: Branding,
    responseDescription: BRANDING_FILE,
    errors: ["404", "411", "413", "415", "422"],
  },

  "post /v1/site/branding/reset": {
    body: null,
    response: Branding,
    responseDescription: "The site branding back at the install defaults.",
  },

  "get /v1/site/isolation": { response: Isolation },

  "get /v1/site/sessions": { response: SiteSessions, errors: ["429"] },

  "get /v1/site/health": {
    response: SiteHealth,
    responseDescription:
      "Install checks. `info` is a notice, not an error: `ingress_rate_limit` is `none` when the " +
      "chart's Ingress has no per-client rate limit, `unknown` when Kaiju's Ingress is not managed " +
      "by the chart and no edge limit was declared.",
  },

  "get /v1/site/system-health": { response: SystemHealth },

  "get /v1/site/system-health/details": {
    response: SystemHealthDetails,
    responseDescription:
      "`nodes` and `services`: `{available: true, rows}` or `{available: false, reason}`.",
  },

  "post /v1/site/system-health/refresh": {
    body: null,
    response: SystemHealth,
    responseDescription: "The page after the refresh; `refreshed` false inside the 30 s window.",
  },

  "put /v1/site/system-health/test-override": {
    body: named("SystemHealthTestOverride", testOverrideInput),
    response: SystemHealth,
    errors: ["400", "404"],
  },

  "delete /v1/site/system-health/test-override": {
    response: SystemHealth,
    errors: ["404"],
  },

  "post /v1/site/isolation/check": {
    body: null,
    response: Isolation,
    responseDescription: "The result of a fresh check.",
  },
};
