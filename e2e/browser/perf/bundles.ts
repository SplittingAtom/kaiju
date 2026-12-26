import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * Per-route first-load JS from `next build` (KOBE-525): Next 16 writes
 * `.next/diagnostics/route-bundle-stats.json` (route, uncompressed first-load bytes, chunk paths
 * relative to the app directory); the gzip size is computed here from the chunks.
 */
export interface RouteBundle {
  readonly route: string;
  readonly rawBytes: number;
  readonly chunks: readonly string[];
}

export interface BundleSize {
  readonly rawBytes: number;
  readonly gzipBytes?: number;
}

const SHAPE =
  "not a route-bundle-stats.json (expected [{route, firstLoadUncompressedJsBytes, firstLoadChunkPaths}])";

export function parseRouteBundleStats(json: unknown): RouteBundle[] {
  if (!Array.isArray(json)) throw new Error(SHAPE);
  return json.map((entry: unknown) => {
    const e = entry as Record<string, unknown>;
    const chunks = e["firstLoadChunkPaths"];
    if (
      typeof e["route"] !== "string" ||
      typeof e["firstLoadUncompressedJsBytes"] !== "number" ||
      !Array.isArray(chunks) ||
      !chunks.every((c) => typeof c === "string")
    ) {
      throw new Error(SHAPE);
    }
    return { route: e["route"], rawBytes: e["firstLoadUncompressedJsBytes"], chunks };
  });
}

/** Sizes by route; `gzipOf` answers a chunk's gzipped size (undefined: missing). */
export function bundleSizes(
  bundles: readonly RouteBundle[],
  gzipOf: (chunk: string) => number | undefined,
): Record<string, BundleSize> {
  const out: Record<string, BundleSize> = {};
  for (const b of bundles) {
    const sizes = b.chunks.map(gzipOf);
    const complete = sizes.every((s): s is number => s !== undefined);
    out[b.route] = complete
      ? { rawBytes: b.rawBytes, gzipBytes: sizes.reduce((a, s) => a + s, 0) }
      : { rawBytes: b.rawBytes };
  }
  return out;
}

/**
 * Adds the chunks of the `next/dynamic` components a route server-renders (Next preloads them
 * with the page, so they are first-load JS too, KOBE-1080), each once, to its chunks and raw size.
 */
export function addPreloaded(
  bundles: readonly RouteBundle[],
  preloadedOf: (route: string) => readonly string[],
  rawOf: (chunk: string) => number | undefined,
): RouteBundle[] {
  return bundles.map((b) => {
    const extra = [...new Set(preloadedOf(b.route))].filter((c) => !b.chunks.includes(c));
    return {
      route: b.route,
      rawBytes: extra.reduce((sum, c) => sum + (rawOf(c) ?? 0), b.rawBytes),
      chunks: [...b.chunks, ...extra],
    };
  });
}

/** The JS chunks of every `next/dynamic` import in a route's module graph (its loadable manifest). */
function loadableChunks(appDir: string, route: string): string[] {
  const manifest = join(
    appDir,
    ".next/server/app",
    route === "/" ? "" : route,
    "page/react-loadable-manifest.json",
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"));
  } catch {
    return [];
  }
  const files = Object.values(parsed as Record<string, { files?: unknown }>).flatMap((e) =>
    Array.isArray(e.files) ? e.files.filter((f): f is string => typeof f === "string") : [],
  );
  return files.filter((f) => f.endsWith(".js")).map((f) => `.next/${f}`);
}

/**
 * Reads a built app (`apps/web` after `next build`). `preloads` says which routes server-render
 * their `next/dynamic` components (the workspace's chat frame renders on workspace routes only);
 * their chunks count as that route's first load.
 */
export function readBundleSizes(
  appDir: string,
  preloads: (route: string) => boolean = () => false,
): Record<string, BundleSize> {
  const stats = JSON.parse(
    readFileSync(join(appDir, ".next/diagnostics/route-bundle-stats.json"), "utf8"),
  ) as unknown;
  const cache = new Map<string, number | undefined>();
  const gzipOf = (chunk: string) => {
    if (!cache.has(chunk)) {
      try {
        cache.set(chunk, gzipSync(readFileSync(join(appDir, chunk))).length);
      } catch {
        cache.set(chunk, undefined);
      }
    }
    return cache.get(chunk);
  };
  const rawOf = (chunk: string) => {
    try {
      return statSync(join(appDir, chunk)).size;
    } catch {
      return undefined;
    }
  };
  const bundles = addPreloaded(
    parseRouteBundleStats(stats),
    (route) => (preloads(route) ? loadableChunks(appDir, route) : []),
    rawOf,
  );
  return bundleSizes(bundles, gzipOf);
}
