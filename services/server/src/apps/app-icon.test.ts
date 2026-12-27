import { describe, expect, it, vi } from "vitest";
import type { RawResponse } from "../connectors/oauth/http.js";
import type { ConnectorUrlPolicy } from "../connectors/url-policy.js";
import {
  APP_ICON_MAX_BYTES,
  appIconOf,
  createAppIconStore,
  guardedIconFetch,
  type AppIcon,
} from "./app-icon.js";

/**
 * KOBE-1134: an app's icon in the rail apps list is its connector's Icon URL, fetched by the
 * server and passed through the logo rules (KOBE-562, KOBE-1101): an SVG only as the inline-safe
 * themed variant, a raster only as a checked `data:` image, anything else no icon (the web's
 * generic app icon).
 */
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const bytes = (s: string) => new TextEncoder().encode(s);
const PLAIN = `<svg ${NS} viewBox="0 0 10 10"><path d="M0 0h10v10z" fill="#336699"/></svg>`;
/** A 1×1 PNG. */
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const svgOf = (icon: AppIcon | null): string => {
  if (icon === null || !("svg" in icon)) throw new Error("expected an SVG icon");
  return icon.svg;
};

describe("appIconOf (KOBE-1134, the logo rules)", () => {
  it("turns an SVG into the inline-safe themed variant (currentColor, prefixed ids)", () => {
    const svg = svgOf(appIconOf(bytes(PLAIN)));
    expect(svg).toBe(
      `<svg ${NS} viewBox="0 0 10 10" fill="currentColor">` +
        '<path d="M0 0h10v10z" fill="currentColor"/></svg>',
    );
  });

  it("refuses a malicious SVG rather than cleaning it", () => {
    for (const hostile of [
      `<svg ${NS}><script>alert(1)</script></svg>`,
      `<svg ${NS} onload="alert(1)"><path d="M0 0"/></svg>`,
      `<svg ${NS}><foreignObject><iframe src="https://x.test"/></foreignObject></svg>`,
      `<svg ${NS}><use href="https://x.test/a.svg#b"/></svg>`,
      `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg ${NS}>&x;</svg>`,
      `<svg ${NS}><a href="javascript:alert(1)"><path d="M0 0"/></a></svg>`,
      `<svg ${NS}><path style="fill:url(https://x.test/p)" d="M0 0"/></svg>`,
    ]) {
      expect(appIconOf(bytes(hostile)), hostile).toBeNull();
    }
  });

  it("drops what the inline form never carries (style, images, animation)", () => {
    const svg = svgOf(
      appIconOf(
        bytes(
          `<svg ${NS} viewBox="0 0 4 4"><style>path{fill:red}</style>` +
            `<image href="#x"/><animate attributeName="x"/><path d="M0 0h4v4z"/></svg>`,
        ),
      ),
    );
    expect(svg).not.toMatch(/<style|<image|<animate/i);
    expect(svg).toContain('<path d="M0 0h4v4z"/>');
  });

  it("keeps a raster as a data: image of its sniffed type, never the declared one", () => {
    expect(appIconOf(PNG)).toEqual({
      image: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`,
    });
  });

  it("gives no icon for missing, empty, oversized, damaged or unknown bytes", () => {
    expect(appIconOf(undefined)).toBeNull();
    expect(appIconOf(new Uint8Array())).toBeNull();
    const big = `<svg ${NS} viewBox="0 0 1 1"><path d="${"M0 0".repeat(APP_ICON_MAX_BYTES / 4)}"/></svg>`;
    expect(bytes(big).length).toBeGreaterThan(APP_ICON_MAX_BYTES);
    expect(appIconOf(bytes(big))).toBeNull();
    expect(appIconOf(PNG.slice(0, 12))).toBeNull();
    expect(appIconOf(bytes("GIF89a....."))).toBeNull();
    expect(appIconOf(bytes("<html><body>not an icon</body></html>"))).toBeNull();
  });
});

describe("createAppIconStore (KOBE-1134)", () => {
  it("fetches each URL once, caches the icon, and maps every URL asked for", async () => {
    const fetch = vi.fn(async (url: string) => (url.endsWith("a.svg") ? bytes(PLAIN) : PNG));
    const store = createAppIconStore({ fetch });
    const first = await store.iconsFor([
      "https://x.test/a.svg",
      "https://x.test/b.png",
      "https://x.test/a.svg",
    ]);
    expect(svgOf(first.get("https://x.test/a.svg") ?? null)).toContain("currentColor");
    expect(first.get("https://x.test/b.png")).toMatchObject({ image: /^data:image\/png;base64,/ });
    await store.iconsFor(["https://x.test/a.svg"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("answers null for a failed or malicious fetch, and remembers the failure for a while", async () => {
    let now = 0;
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("boom")) throw new Error("unreachable");
      return bytes(`<svg ${NS}><script>alert(1)</script></svg>`);
    });
    const store = createAppIconStore({ fetch, now: () => now, failureTtlMs: 1000 });
    const icons = await store.iconsFor(["https://x.test/boom", "https://x.test/evil.svg"]);
    expect(icons.get("https://x.test/boom")).toBeNull();
    expect(icons.get("https://x.test/evil.svg")).toBeNull();
    await store.iconsFor(["https://x.test/boom"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    now = 2000;
    await store.iconsFor(["https://x.test/boom"]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not hold the list for a slow host: null now, the icon once it arrives", async () => {
    let release: (b: Uint8Array) => void = () => undefined;
    const fetch = vi.fn(() => new Promise<Uint8Array>((resolve) => (release = resolve)));
    const store = createAppIconStore({ fetch, waitMs: 5 });
    expect((await store.iconsFor(["https://x.test/slow.svg"])).get("https://x.test/slow.svg")).toBe(
      null,
    );
    release(bytes(PLAIN));
    const later = await store.iconsFor(["https://x.test/slow.svg"]);
    expect(svgOf(later.get("https://x.test/slow.svg") ?? null)).toContain("currentColor");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps at most `max` icons", async () => {
    const fetch = vi.fn(async () => PNG);
    const store = createAppIconStore({ fetch, max: 2 });
    await store.iconsFor(["https://x.test/1", "https://x.test/2", "https://x.test/3"]);
    await store.iconsFor(["https://x.test/1"]);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

describe("guardedIconFetch (KOBE-1134)", () => {
  const policy: ConnectorUrlPolicy = {
    allowHttp: false,
    allowedPorts: [443],
    allowedInternalCidrs: [],
    deniedCidrs: [],
    resolve: async (host) => (host === "inside.test" ? ["10.0.0.5"] : ["93.184.216.34"]),
  };
  const answer = (over: Partial<RawResponse> = {}): RawResponse => ({
    status: 200,
    headers: {},
    text: "",
    bytes: Buffer.from(PNG),
    ...over,
  });

  it("sends a capped GET through the connector address policy and returns the bytes", async () => {
    const request = vi.fn(async () => answer());
    const fetch = guardedIconFetch(policy, { request });
    expect(await fetch("https://icons.test/a.png")).toEqual(new Uint8Array(PNG));
    expect(request).toHaveBeenCalledWith(
      new URL("https://icons.test/a.png"),
      expect.objectContaining({ policy }),
      expect.objectContaining({ method: "GET", maxBytes: APP_ICON_MAX_BYTES }),
    );
  });

  it("never asks a private address, plain http, and gives nothing for errors or a too-large body", async () => {
    const request = vi.fn(async () => answer());
    const fetch = guardedIconFetch(policy, { request });
    expect(await fetch("https://inside.test/a.png")).toBeUndefined();
    expect(await fetch("http://icons.test/a.png")).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    const failing = guardedIconFetch(policy, {
      request: vi.fn(async () => {
        throw new Error("redirect");
      }),
    });
    expect(await failing("https://icons.test/a.png")).toBeUndefined();
    const notFound = guardedIconFetch(policy, {
      request: vi.fn(async () => answer({ status: 404 })),
    });
    expect(await notFound("https://icons.test/a.png")).toBeUndefined();
    const tooBig = guardedIconFetch(policy, {
      request: vi.fn(async () => answer({ text: undefined, bytes: undefined })),
    });
    expect(await tooBig("https://icons.test/a.png")).toBeUndefined();
  });
});
