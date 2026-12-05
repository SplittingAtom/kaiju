import { isDeepStrictEqual } from "node:util";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  BRANDING_ASSET_KINDS,
  BRANDING_ASSET_MAX_BYTES,
  BRANDING_SETTING_KEYS,
  DEFAULT_APP_NAME,
  DEFAULT_LOGO_THEME_COLOR,
  DEFAULT_SHOW_NAME,
  DEFAULT_THEME,
  ACCENT_PATTERN,
  appNameSchema,
  brandingAssetKindSchema,
  checkFloor,
  checkLogoColours,
  logoColorsSchema,
  themeSettingsSchema,
  type BrandingAssetKind,
  type FloorFailure,
} from "@kaiju/protocol";
import { inArray, siteBrandingAssets, siteSettings, sql, type KaijuTx } from "@kaiju/db";
import { auditRequestContext } from "../audit/context.js";
import { recordAudit } from "../audit/record.js";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import {
  BRANDING_KEYS,
  clearSetting,
  readBrandingSettings,
  storeSetting,
  themeLabel,
} from "../branding/settings.js";
import { auditBrandingDefaults, writeBrandingDefaults } from "../branding/defaults.js";
import { inspectImage } from "../branding/sniff.js";
import {
  brandingCache,
  deleteAsset,
  sha256Hex,
  storeAsset,
  type BrandingSnapshot,
  type DerivedAsset,
  type StoredAsset,
} from "../branding/store.js";
import type { ServerDeps } from "../deps.js";
import { openUpload } from "../uploads/parse.js";
import { readCappedStream } from "../http/read-capped.js";
import { param, readJson } from "../http/request.js";

/**
 * Site branding (theming plan §4.2, TH4-TH8, TH12). The two GETs are public (no session, mounted
 * before the auth middleware like /v1/setup; they write nothing); the writes need
 * `site.settings.manage` and pass the API's CSRF origin check. One `site.branding.updated` audit
 * event per changed setting, with a label or the file's sha256, never the bytes.
 */

/** TH8: assets never run anything, even if opened directly. */
const ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const IMMUTABLE = "public, max-age=31536000, immutable";
/** Room for the multipart boundaries and part headers around the one file. */
const MULTIPART_OVERHEAD = 16 * 1024;
/** The audit value of a removed file or a reset (a label, TH12). */
const REMOVED = "removed";

/** Whether `If-None-Match` names `etag` (weak or strong, or `*`). */
function ifNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === "*" || t === etag);
}

const fail = (
  c: Context,
  status: 400 | 404 | 411 | 413 | 415 | 422,
  code: string,
  message: string,
  extra = {},
) => c.json({ code, message, ...extra }, status);

/**
 * The file `GET /assets/:kind` serves. KOBE-562: while "Logo takes the theme colour" is on, the
 * inline-safe logo at `?inline=1` and the themed favicon instead of the upload, each by its own
 * hash and with the same headers; `?inline=1` names nothing otherwise.
 */
function servedFile(
  snapshot: BrandingSnapshot,
  kind: BrandingAssetKind,
  inline: boolean,
): StoredAsset | DerivedAsset | undefined {
  if (inline) return (kind === "logo" && snapshot.variants.inlineLogo) || undefined;
  if (kind === "favicon" && snapshot.variants.themedFavicon) return snapshot.variants.themedFavicon;
  return snapshot.assets.get(kind);
}

/** `GET /v1/site/branding` and `GET /v1/site/branding/assets/:kind`: public (TH6). */
export function siteBrandingPublicRoutes(deps: ServerDeps): Hono {
  const app = new Hono();
  const cache = brandingCache(deps.database.db);
  const context = auditRequestContext(deps);

  app.get("/", context, async (c) => {
    const snapshot = await cache.get();
    c.header("ETag", snapshot.etag);
    c.header("Cache-Control", "no-cache");
    if (ifNoneMatch(c.req.header("if-none-match"), snapshot.etag)) return c.body(null, 304);
    c.header("Content-Type", "application/json; charset=utf-8");
    return c.body(snapshot.body, 200);
  });

  app.get("/assets/:kind", context, async (c) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", ASSET_CSP);
    const kind = param(c, "kind", brandingAssetKindSchema);
    const asset = kind.success
      ? servedFile(await cache.get(), kind.data, c.req.query("inline") === "1")
      : undefined;
    if (!asset) return fail(c, 404, "not_found", "No such branding file.");
    const etag = `"${asset.sha256}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", c.req.query("v") === asset.sha256 ? IMMUTABLE : "no-cache");
    if (ifNoneMatch(c.req.header("if-none-match"), etag)) return c.body(null, 304);
    c.header("Content-Type", asset.contentType);
    return c.body(new Uint8Array(asset.bytes), 200);
  });

  return app;
}

/**
 * The settings the caller saw (KOBE-622): the change is refused 409 `changed_since_approval` when
 * any named one differs now, checked under the branding lock (the Kaiju MCP tool sends the approved
 * before-state; the console sends none).
 */
const brandingExpectedSchema = z
  .strictObject({
    appName: z.string().max(200),
    showName: z.boolean(),
    theme: themeSettingsSchema,
    logoThemeColor: z.boolean(),
    logoColors: logoColorsSchema,
  })
  .partial();

/** A logo colour change (KOBE-899): a scheme left out stays, null goes back to the theme text. */
const logoColorsChangeSchema = z
  .strictObject({
    light: z.string().regex(ACCENT_PATTERN, "A logo colour is #rrggbb in lowercase.").nullable(),
    dark: z.string().regex(ACCENT_PATTERN, "A logo colour is #rrggbb in lowercase.").nullable(),
  })
  .partial();

export const brandingPutSchema = z
  .strictObject({
    appName: appNameSchema.optional(),
    showName: z.boolean().optional(),
    theme: themeSettingsSchema.optional(),
    logoThemeColor: z.boolean().optional(),
    logoColors: logoColorsChangeSchema.optional(),
    expected: brandingExpectedSchema.optional(),
  })
  .refine(
    (v) =>
      [v.appName, v.showName, v.theme, v.logoThemeColor, v.logoColors].some(
        (field) => field !== undefined,
      ),
    { message: "Change at least one of appName, showName, theme, logoThemeColor and logoColors." },
  );

/** Serialises branding changes, so a before-state check and its change are one step. */
const BRANDING_LOCK = sql`SELECT pg_advisory_xact_lock(hashtext('kobe.site_branding'))`;

const noFields = z.strictObject({});

type Setting =
  | "app_name"
  | "show_name"
  | "theme"
  | "logo_theme_color"
  | "logo_color_light"
  | "logo_color_dark"
  | BrandingAssetKind;

/** The audit value of a logo colour back to the theme text (KOBE-899). */
const DEFAULT_LABEL = "default";

/** The 422 for colours under the floor: the first failure's ratio in the message. */
function floorFailed(c: Context, failures: readonly FloorFailure[], what: string, advice: string) {
  const first = failures[0];
  const detail = first ? ` (${first.rule}: ${first.ratio}:1, needs ${first.required}:1)` : "";
  const message = `${what} does not reach the contrast floor${detail}. ${advice}`;
  return fail(c, 422, "contrast_floor", message, { failures });
}

async function audited(tx: KaijuTx, setting: Setting, value: string): Promise<void> {
  await recordAudit(tx, { action: "site.branding.updated", target: { setting, value } });
}

/** The admin routes under `/v1/site/branding` (Owner/Admin: `site.settings.manage`). */
export function siteBrandingRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  const cache = brandingCache(db);

  app.use(requireSitePermission("site.settings.manage"));

  const current = async (c: Context) => {
    cache.invalidate();
    return c.json(JSON.parse((await cache.get()).body) as unknown);
  };

  app.put("/", async (c) => {
    const parsed = brandingPutSchema.safeParse(await readJson(c, null));
    if (!parsed.success) {
      return fail(
        c,
        400,
        "invalid_request",
        parsed.error.issues[0]?.message ?? "Check the fields.",
      );
    }
    const { appName, showName, theme, logoThemeColor, logoColors, expected } = parsed.data;
    if (theme?.preset === "custom") {
      const floor = checkFloor(theme);
      if (!floor.ok) {
        return floorFailed(
          c,
          floor.failures,
          "This accent",
          "Choose a darker or more saturated colour.",
        );
      }
    }
    if (logoColors !== undefined) {
      const failures = checkLogoColours({
        light: logoColors.light ?? null,
        dark: logoColors.dark ?? null,
      });
      if (failures.length > 0) {
        return floorFailed(
          c,
          failures,
          "This logo colour",
          "Choose a colour that stands out from that theme's header (3:1).",
        );
      }
    }
    const stale = await db.transaction(async (tx) => {
      await tx.execute(BRANDING_LOCK);
      const before = await readBrandingSettings(tx);
      if (expected !== undefined) {
        const differs = (Object.keys(expected) as (keyof typeof expected)[]).some(
          (k) => expected[k] !== undefined && !isDeepStrictEqual(expected[k], before[k]),
        );
        if (differs) return true;
      }
      const changes: [Setting, string, string, string][] = [];
      if (appName !== undefined && appName !== before.appName) {
        changes.push(["app_name", BRANDING_SETTING_KEYS.appName, appName, appName]);
      }
      if (showName !== undefined && showName !== before.showName) {
        changes.push([
          "show_name",
          BRANDING_SETTING_KEYS.showName,
          String(showName),
          String(showName),
        ]);
      }
      if (logoThemeColor !== undefined && logoThemeColor !== before.logoThemeColor) {
        const value = String(logoThemeColor);
        changes.push(["logo_theme_color", BRANDING_SETTING_KEYS.logoThemeColor, value, value]);
      }
      const colourKeys = {
        light: ["logo_color_light", BRANDING_SETTING_KEYS.logoColorLight],
        dark: ["logo_color_dark", BRANDING_SETTING_KEYS.logoColorDark],
      } as const;
      for (const scheme of ["light", "dark"] as const) {
        const next = logoColors?.[scheme];
        if (next === undefined || next === before.logoColors[scheme]) continue;
        const [setting, key] = colourKeys[scheme];
        // An empty value clears the key (back to the theme text).
        changes.push([setting, key, next ?? "", next ?? DEFAULT_LABEL]);
      }
      if (theme !== undefined && JSON.stringify(theme) !== JSON.stringify(before.theme)) {
        changes.push([
          "theme",
          BRANDING_SETTING_KEYS.theme,
          JSON.stringify(theme),
          themeLabel(theme),
        ]);
      }
      // Audit last: every write first, then one event per changed setting.
      for (const [, key, value] of changes) {
        if (value === "") await clearSetting(tx, key);
        else await storeSetting(tx, key, value);
      }
      for (const [setting, , , label] of changes) await audited(tx, setting, label);
      return false;
    });
    if (stale) {
      return c.json(
        {
          code: "changed_since_approval",
          message: "The branding changed meanwhile; nothing was changed.",
        },
        409,
      );
    }
    return current(c);
  });

  app.put("/assets/:kind", async (c) => {
    const parsedKind = param(c, "kind", brandingAssetKindSchema);
    if (!parsedKind.success) return fail(c, 404, "not_found", "No such branding file.");
    const kind = parsedKind.data;
    if (!c.req.header("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      return fail(c, 415, "invalid_request", "Send multipart/form-data with one file.");
    }
    // Refused before a byte of the body is read (§7).
    const maxBytes = BRANDING_ASSET_MAX_BYTES[kind];
    const length = Number(c.req.header("content-length") ?? "NaN");
    if (!Number.isSafeInteger(length) || length < 0) {
      return fail(c, 411, "invalid_request", "Content-Length is required.");
    }
    if (length > maxBytes + MULTIPART_OVERHEAD) {
      return fail(
        c,
        413,
        "file_too_large",
        `Files over ${maxBytes / 1024} KiB are not accepted here.`,
      );
    }
    const body = c.req.raw.body;
    if (!body) return fail(c, 400, "invalid_request", "Malformed upload.");
    const opened = await openUpload(
      c.req.header("content-type"),
      Readable.fromWeb(body as WebReadableStream<Uint8Array>),
      noFields,
    );
    if (!opened.ok) return fail(c, 400, "invalid_request", opened.reason);
    const bytes = await readCappedStream(opened.upload.file, maxBytes);
    if (bytes === undefined) {
      return fail(
        c,
        413,
        "file_too_large",
        `Files over ${maxBytes / 1024} KiB are not accepted here.`,
      );
    }
    const finished = await opened.upload.finished.catch(() => null);
    if (finished === null)
      return fail(c, 400, "invalid_request", "The multipart body is malformed.");
    if (finished.extra) return fail(c, 400, "invalid_request", "Send exactly one file.");
    if (bytes.length === 0) return fail(c, 400, "invalid_request", "The file is empty.");
    const image = inspectImage(kind, bytes);
    if (!image.ok) return fail(c, image.status, image.code, image.message);
    const sha256 = sha256Hex(bytes);
    const userId = c.get("user").id;
    await db.transaction(async (tx) => {
      await storeAsset(tx, {
        kind,
        bytes,
        contentType: image.contentType,
        sha256,
        width: image.width,
        height: image.height,
        updatedBy: userId,
      });
      await audited(tx, kind, sha256);
    });
    return current(c);
  });

  app.delete("/assets/:kind", async (c) => {
    const parsedKind = param(c, "kind", brandingAssetKindSchema);
    if (!parsedKind.success) return fail(c, 404, "not_found", "No such branding file.");
    const kind = parsedKind.data;
    const removed = await db.transaction(async (tx) => {
      if (!(await deleteAsset(tx, kind))) return false;
      await audited(tx, kind, REMOVED);
      return true;
    });
    if (!removed) return fail(c, 404, "not_found", "No such branding file.");
    return current(c);
  });

  /**
   * TH12: the name, the files and the style back to Kaiju's, or to the chart's branding defaults
   * where set (KOBE-503), in one transaction.
   */
  app.post("/reset", async (c) => {
    await db.transaction(async (tx) => {
      await tx.execute(BRANDING_LOCK);
      const settings = await tx
        .delete(siteSettings)
        .where(inArray(siteSettings.key, [...BRANDING_KEYS]))
        .returning({ key: siteSettings.key });
      const assets = await tx
        .delete(siteBrandingAssets)
        .where(inArray(siteBrandingAssets.kind, [...BRANDING_ASSET_KINDS]))
        .returning({ kind: siteBrandingAssets.kind });
      // The chart's branding defaults (KOBE-503) are this install's defaults: the reset returns to
      // them in the same transaction (a failure rolls the reset back). Without chart values the
      // keys stay unset.
      const seeded = await writeBrandingDefaults(tx, deps.brandingDefaults);
      const removedKeys = new Set(settings.map((r) => r.key));
      const defaults: [Setting, string, string][] = [
        ["app_name", BRANDING_SETTING_KEYS.appName, DEFAULT_APP_NAME],
        ["show_name", BRANDING_SETTING_KEYS.showName, String(DEFAULT_SHOW_NAME)],
        ["theme", BRANDING_SETTING_KEYS.theme, themeLabel(DEFAULT_THEME)],
        [
          "logo_theme_color",
          BRANDING_SETTING_KEYS.logoThemeColor,
          String(DEFAULT_LOGO_THEME_COLOR),
        ],
        ["logo_color_light", BRANDING_SETTING_KEYS.logoColorLight, DEFAULT_LABEL],
        ["logo_color_dark", BRANDING_SETTING_KEYS.logoColorDark, DEFAULT_LABEL],
      ];
      for (const [setting, key, label] of defaults) {
        if (removedKeys.has(key)) await audited(tx, setting, label);
      }
      for (const kind of BRANDING_ASSET_KINDS) {
        if (assets.some((a) => a.kind === kind)) await audited(tx, kind, REMOVED);
      }
      // The reset's events, then the seed's system events (even where the value did not change).
      await auditBrandingDefaults(tx, seeded);
    });
    return current(c);
  });

  return app;
}
