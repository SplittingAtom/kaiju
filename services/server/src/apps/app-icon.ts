import { detectType, inspectImage } from "../branding/sniff.js";
import { themedLogoSvg } from "../branding/svg-themed.js";
import { rawRequest } from "../connectors/oauth/http.js";
import { checkConnectorUrl, type ConnectorUrlPolicy } from "../connectors/url-policy.js";

/**
 * App icons in the Workspace Rail (KOBE-1134): an app's icon is its connector's **Icon URL** (the
 * one the connector catalog shows), which members' pages could not load themselves (the page CSP
 * allows only `'self'` and `data:` images, and a third-party host would see every member's
 * address). The server fetches it once through the connector address policy (https, public
 * addresses only, pinned connection, no redirects, capped size and time) and passes it through
 * the logo rules (KOBE-562, TH8, KOBE-1101):
 *
 * - an SVG only as the inline-safe themed variant (`themedLogoSvg`: the TH8 reader's refusals
 *   first, then the allowlist; it takes `currentColor`), which the web checks again
 *   (`inlineSafeMarkup`) before it reaches the DOM;
 * - a PNG, JPEG, WebP or ICO only after `inspectImage` sniffed its type from the bytes and checked
 *   its size, as a `data:` URL of the sniffed type (an `<img>` never runs anything);
 * - anything else, or nothing, is no icon: the web shows its generic app icon.
 */

/** Largest icon accepted (fetched or inlined), per app. */
export const APP_ICON_MAX_BYTES = 64 * 1024;
/** One fetch's deadline (DNS, connect, body). */
export const APP_ICON_TIMEOUT_MS = 5_000;
/** How long the apps list waits for an icon not fetched yet; later lists get it from the cache. */
export const APP_ICON_WAIT_MS = 1_500;
const ICON_TTL_MS = 60 * 60_000;
const FAILURE_TTL_MS = 10 * 60_000;
const ICON_CACHE_MAX = 256;

/** What the rail apps list carries: inline-safe SVG markup, or a checked raster `data:` URL. */
export type AppIcon = { readonly svg: string } | { readonly image: string };

/** The icon these bytes make under the logo rules, or null. */
export function appIconOf(bytes: Uint8Array | undefined): AppIcon | null {
  if (bytes === undefined || bytes.length === 0 || bytes.length > APP_ICON_MAX_BYTES) return null;
  const type = detectType(bytes);
  if (type === null) return null;
  if (type === "image/svg+xml") {
    const themed = themedLogoSvg(bytes);
    return themed.ok && themed.svg.length <= APP_ICON_MAX_BYTES ? { svg: themed.svg } : null;
  }
  const checked = inspectImage(type === "image/x-icon" ? "favicon" : "logo", bytes);
  if (!checked.ok) return null;
  return { image: `data:${checked.contentType};base64,${Buffer.from(bytes).toString("base64")}` };
}

/** Fetches an icon URL's bytes; undefined when it cannot (never throws). */
export type AppIconFetch = (url: string) => Promise<Uint8Array | undefined>;

/** The connectors' guarded client (`rawRequest` after `checkConnectorUrl`), for icons. */
export function guardedIconFetch(
  policy: ConnectorUrlPolicy,
  options: { readonly request?: typeof rawRequest; readonly timeoutMs?: number } = {},
): AppIconFetch {
  const request = options.request ?? rawRequest;
  const timeoutMs = options.timeoutMs ?? APP_ICON_TIMEOUT_MS;
  return async (url) => {
    try {
      const checked = await checkConnectorUrl(url, policy);
      if (!checked.ok) return undefined;
      const res = await request(
        new URL(checked.url),
        { policy, timeoutMs },
        {
          method: "GET",
          headers: {
            accept: "image/svg+xml,image/png,image/webp,image/jpeg,image/x-icon;q=0.9",
            "user-agent": "kaiju-server",
          },
          maxBytes: APP_ICON_MAX_BYTES,
        },
      );
      if (res.status !== 200 || res.bytes === undefined) return undefined;
      return new Uint8Array(res.bytes);
    } catch {
      return undefined;
    }
  };
}

export interface AppIconStore {
  /** The icon of each URL (null: none, or not fetched yet), waiting at most `waitMs` overall. */
  iconsFor(urls: readonly string[]): Promise<ReadonlyMap<string, AppIcon | null>>;
}

interface Cached {
  readonly at: number;
  readonly ttl: number;
  readonly icon: AppIcon | null;
}

/**
 * Icons by URL, fetched once and kept (an hour; a failure ten minutes), bounded (the oldest
 * goes first). An expired entry still answers while it is fetched again.
 */
export function createAppIconStore(options: {
  readonly fetch: AppIconFetch;
  readonly waitMs?: number;
  readonly ttlMs?: number;
  readonly failureTtlMs?: number;
  readonly max?: number;
  readonly now?: () => number;
}): AppIconStore {
  const waitMs = options.waitMs ?? APP_ICON_WAIT_MS;
  const ttlMs = options.ttlMs ?? ICON_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? FAILURE_TTL_MS;
  const max = options.max ?? ICON_CACHE_MAX;
  const now = options.now ?? Date.now;
  const cache = new Map<string, Cached>();
  const pending = new Map<string, Promise<AppIcon | null>>();

  const remember = (url: string, icon: AppIcon | null) => {
    cache.delete(url);
    while (cache.size >= max) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    cache.set(url, { at: now(), ttl: icon === null ? failureTtlMs : ttlMs, icon });
  };

  const load = (url: string): Promise<AppIcon | null> => {
    const running = pending.get(url);
    if (running) return running;
    const started = options
      .fetch(url)
      .then(appIconOf, () => null)
      .then((icon) => {
        remember(url, icon);
        pending.delete(url);
        return icon;
      });
    pending.set(url, started);
    return started;
  };

  return {
    async iconsFor(urls) {
      const unique = [...new Set(urls)];
      let timer: NodeJS.Timeout | undefined;
      const waited = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), waitMs);
        timer.unref?.();
      });
      try {
        const entries = await Promise.all(
          unique.map(async (url): Promise<readonly [string, AppIcon | null]> => {
            const hit = cache.get(url);
            if (hit && now() - hit.at < hit.ttl) return [url, hit.icon];
            const got = await Promise.race([load(url), waited]);
            return [url, got === "late" ? (hit?.icon ?? null) : got];
          }),
        );
        return new Map(entries);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
