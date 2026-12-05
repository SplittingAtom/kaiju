import { createHash } from "node:crypto";
import {
  BRANDING_ASSET_KINDS,
  type BrandingAssetKind,
  type LogoColors,
  type LogoPaint,
  type SiteBranding,
} from "@kaiju/protocol";
import { eq, siteBrandingAssets, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { readBrandingSettings, type BrandingSettings } from "./settings.js";
import { svgPaint } from "./svg-paint.js";
import { themedFaviconSvg, themedLogoSvg, type ThemedSvg } from "./svg-themed.js";

/**
 * Branding storage and the public snapshot (TH6, TH7): the settings and the files, read together
 * and read from the database on every request (no per-replica cache; see BrandingCache).
 */

export interface StoredAsset {
  readonly kind: BrandingAssetKind;
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly sha256: string;
  readonly width: number | null;
  readonly height: number | null;
}

/** A file the server derives from an upload (KOBE-562), served like the upload itself. */
export interface DerivedAsset {
  readonly bytes: Buffer;
  readonly contentType: "image/svg+xml";
  readonly sha256: string;
}

/** The themed variants in force: only while `logoThemeColor` is on and the upload is an SVG. */
export interface BrandingVariants {
  /** The inline-safe logo (`…/assets/logo?inline=1`). */
  readonly inlineLogo: DerivedAsset | null;
  /** The favicon in currentColor with its own scheme colours, served instead of the upload. */
  readonly themedFavicon: DerivedAsset | null;
}

export const NO_VARIANTS: BrandingVariants = Object.freeze({
  inlineLogo: null,
  themedFavicon: null,
});

export interface BrandingSnapshot {
  readonly settings: BrandingSettings;
  readonly assets: ReadonlyMap<BrandingAssetKind, StoredAsset>;
  readonly variants: BrandingVariants;
  /** `GET /v1/site/branding`'s body and its strong ETag. */
  readonly body: string;
  readonly etag: string;
}

export const sha256Hex = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

export const assetUrl = (kind: BrandingAssetKind, sha256: string): string =>
  `/v1/site/branding/assets/${kind}?v=${sha256}`;

export const inlineLogoUrl = (sha256: string): string =>
  `/v1/site/branding/assets/logo?inline=1&v=${sha256}`;

const SVG = "image/svg+xml";
/** Derived variants by source sha256 and kind: a pure function of the bytes, kept per replica. */
const derived = new Map<string, DerivedAsset | null>();
const DERIVED_MAX = 16;

function derive(
  asset: StoredAsset | undefined,
  make: (bytes: Uint8Array) => ThemedSvg,
  variant = "",
): DerivedAsset | null {
  if (asset?.contentType !== SVG) return null;
  const key = `${asset.kind}:${asset.sha256}:${variant}`;
  const known = derived.get(key);
  if (known !== undefined) return known;
  const result = make(asset.bytes);
  const value: DerivedAsset | null = result.ok
    ? { bytes: Buffer.from(result.svg, "utf8"), contentType: SVG, sha256: sha256Hex(result.svg) }
    : null;
  if (derived.size >= DERIVED_MAX) derived.clear();
  derived.set(key, value);
  return value;
}

/**
 * The themed variants for these settings and files (KOBE-562). An upload the reader refuses today
 * (stored under older rules) has no variant: the page keeps showing it as an image.
 */
export function brandingVariants(
  settings: BrandingSettings,
  assets: ReadonlyMap<BrandingAssetKind, StoredAsset>,
): BrandingVariants {
  if (!settings.logoThemeColor) return NO_VARIANTS;
  const colours: LogoColors = settings.logoColors;
  return {
    inlineLogo: derive(assets.get("logo"), themedLogoSvg),
    themedFavicon: derive(
      assets.get("favicon"),
      (bytes) => themedFaviconSvg(bytes, colours),
      `${colours.light ?? ""}/${colours.dark ?? ""}`,
    ),
  };
}

/** Paint readings by logo sha256 (a pure function of the bytes), kept per replica. */
const paints = new Map<string, LogoPaint | null>();

/** What an SVG logo's paints come to (KOBE-899); undefined for a raster or refused logo. */
export function logoPaint(asset: StoredAsset | undefined): LogoPaint | undefined {
  if (asset?.contentType !== SVG) return undefined;
  let value = paints.get(asset.sha256);
  if (value === undefined) {
    value = svgPaint(asset.bytes);
    if (paints.size >= DERIVED_MAX) paints.clear();
    paints.set(asset.sha256, value);
  }
  return value ?? undefined;
}

export function publicBranding(
  settings: BrandingSettings,
  assets: ReadonlyMap<BrandingAssetKind, StoredAsset>,
  variants: BrandingVariants = NO_VARIANTS,
): SiteBranding {
  const url = (kind: BrandingAssetKind) => {
    const asset = assets.get(kind);
    return asset ? assetUrl(kind, asset.sha256) : undefined;
  };
  /** The known pixel box of `kind` under the given field names (both sides or neither). */
  const size = (kind: BrandingAssetKind, w: string, h: string) => {
    const asset = assets.get(kind);
    return asset?.width && asset.height ? { [w]: asset.width, [h]: asset.height } : {};
  };
  const light = url("logo");
  const { inlineLogo, themedFavicon } = variants;
  // An inline logo takes the theme's colours in both schemes: the dark logo is not used (KOBE-562).
  const dark = inlineLogo ? undefined : url("logo_dark");
  const favicon = themedFavicon ? assetUrl("favicon", themedFavicon.sha256) : url("favicon");
  const paint = logoPaint(assets.get("logo"));
  return {
    appName: settings.appName,
    showName: settings.showName,
    // A dark logo alone is not shown: it is the light logo's variant.
    logo:
      light === undefined
        ? null
        : {
            url: light,
            ...size("logo", "width", "height"),
            ...(dark ? { dark, ...size("logo_dark", "darkWidth", "darkHeight") } : {}),
            ...(inlineLogo ? { inline: inlineLogoUrl(inlineLogo.sha256) } : {}),
            ...(paint ? { paint } : {}),
          },
    favicon: favicon ?? null,
    theme: settings.theme,
    logoThemeColor: settings.logoThemeColor,
    logoColors: settings.logoColors,
  };
}

async function loadSnapshot(db: KaijuDb): Promise<BrandingSnapshot> {
  const [settings, rows] = await Promise.all([
    readBrandingSettings(db),
    db
      .select({
        kind: siteBrandingAssets.kind,
        bytes: siteBrandingAssets.bytes,
        contentType: siteBrandingAssets.contentType,
        sha256: siteBrandingAssets.sha256,
        width: siteBrandingAssets.width,
        height: siteBrandingAssets.height,
      })
      .from(siteBrandingAssets),
  ]);
  const assets = new Map<BrandingAssetKind, StoredAsset>();
  for (const row of rows) {
    const kind = BRANDING_ASSET_KINDS.find((k) => k === row.kind);
    if (kind) assets.set(kind, { ...row, kind });
  }
  const variants = brandingVariants(settings, assets);
  const body = JSON.stringify(publicBranding(settings, assets, variants));
  return { settings, assets, variants, body, etag: `"${sha256Hex(body).slice(0, 32)}"` };
}

/**
 * The snapshot loader. It keeps no time-based cache: the server runs several replicas, and a write
 * on one replica must show on the very next read on every replica (the web's 30 s cache and its
 * refresh route, KOBE-501, rely on `GET /v1/site/branding` being current right after a save; with
 * a per-replica TTL the admin's reload showed the old values). Concurrent reads share one load; the
 * rows are few and small, and browsers hold the assets by hash (`?v=`), so this costs little.
 */
export class BrandingCache {
  private inflight: Promise<BrandingSnapshot> | undefined;

  constructor(private readonly db: KaijuDb) {}

  get(): Promise<BrandingSnapshot> {
    if (this.inflight) return this.inflight;
    const snapshot = loadSnapshot(this.db);
    this.inflight = snapshot;
    const done = () => {
      if (this.inflight === snapshot) this.inflight = undefined;
    };
    snapshot.then(done, done);
    return snapshot;
  }

  /** Drops a load in flight so the next read starts fresh (after this replica's own writes). */
  invalidate(): void {
    this.inflight = undefined;
  }
}

const caches = new WeakMap<KaijuDb, BrandingCache>();

/** The replica's loader for this database (shared by the public and the admin routes). */
export function brandingCache(db: KaijuDb): BrandingCache {
  let cache = caches.get(db);
  if (!cache) {
    cache = new BrandingCache(db);
    caches.set(db, cache);
  }
  return cache;
}

export interface NewAsset {
  readonly kind: BrandingAssetKind;
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly sha256: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly updatedBy: string;
}

/** Inserts or replaces the file of `asset.kind`. */
export async function storeAsset(tx: KaijuTx, asset: NewAsset): Promise<void> {
  const values = {
    bytes: asset.bytes,
    contentType: asset.contentType,
    sha256: asset.sha256,
    byteSize: asset.bytes.length,
    width: asset.width,
    height: asset.height,
    updatedBy: asset.updatedBy,
    updatedAt: new Date(),
  };
  await tx
    .insert(siteBrandingAssets)
    .values({ kind: asset.kind, ...values })
    .onConflictDoUpdate({ target: siteBrandingAssets.kind, set: values });
}

/** Removes the file of `kind`; false when there was none. */
export async function deleteAsset(tx: KaijuTx, kind: BrandingAssetKind): Promise<boolean> {
  const removed = await tx
    .delete(siteBrandingAssets)
    .where(eq(siteBrandingAssets.kind, kind))
    .returning({ kind: siteBrandingAssets.kind });
  return removed.length > 0;
}
