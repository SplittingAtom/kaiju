import type { SiteBranding } from "@kaiju/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  BRANDING_CACHE_MS,
  BRANDING_LOG_INTERVAL_MS,
  createBrandingLoader,
  DEFAULT_BRANDING,
} from "./branding-server";

/** KOBE-500 (TH5, ac-3): fetch with a timeout, 30 s cache, defaults on failure, rate-limited log. */
const ACME: SiteBranding = {
  appName: "Acme",
  showName: false,
  logo: {
    url: "/v1/site/branding/assets/logo?v=ab",
    dark: "/v1/site/branding/assets/logo_dark?v=cd",
  },
  favicon: "/v1/site/branding/assets/favicon?v=ef",
  theme: { preset: "forest" },
  logoThemeColor: false,
  logoColors: { light: null, dark: null },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Lets a background refresh settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(
  respond: (url: string, init?: RequestInit) => Promise<Response>,
  timeoutMs?: number,
) {
  let t = 1_000_000;
  const lines: string[] = [];
  const fetchMock = vi.fn(respond);
  const load = createBrandingLoader({
    serverUrl: "http://kaiju-server",
    fetch: fetchMock as unknown as typeof fetch,
    now: () => t,
    log: (line) => lines.push(line),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { load, fetchMock, lines, advance: (ms: number) => (t += ms) };
}

describe("getSiteBranding loader", () => {
  it("defaults are Kaiju, the name shown, no assets, the default preset", () => {
    expect(DEFAULT_BRANDING).toEqual({
      appName: "Kaiju",
      showName: true,
      logo: null,
      favicon: null,
      theme: { preset: "default" },
      logoThemeColor: false,
      logoColors: { light: null, dark: null },
    });
  });

  it("fetches the server's public branding route and validates it", async () => {
    const { load, fetchMock } = setup(async () => json(ACME));
    expect(await load()).toEqual(ACME);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://kaiju-server/v1/site/branding");
    expect(init?.cache).toBe("no-store");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("caches for 30 s, then serves the kept value while ONE background refresh runs", async () => {
    let body: SiteBranding = ACME;
    let release: () => void = () => undefined;
    let gate: Promise<void> = Promise.resolve();
    const { load, fetchMock, advance } = setup(async () => {
      await gate;
      return json(body);
    });
    await Promise.all([load(), load(), load()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    advance(BRANDING_CACHE_MS - 1);
    await load();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    advance(1);
    body = { ...ACME, appName: "Acme 2" };
    gate = new Promise((r) => (release = r));
    // Stale and due: every render gets the kept value at once; only one refresh starts.
    expect(await Promise.all([load(), load(), load()])).toEqual([ACME, ACME, ACME]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release();
    await flush();
    expect((await load()).appName).toBe("Acme 2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves the last good branding when a refresh fails, and logs it", async () => {
    let up = true;
    const { load, lines, advance, fetchMock } = setup(async () =>
      up ? json(ACME) : Promise.reject(new TypeError("fetch failed")),
    );
    expect(await load()).toEqual(ACME);
    up = false;
    advance(BRANDING_CACHE_MS);
    expect(await load()).toEqual(ACME);
    await flush();
    expect(await load()).toEqual(ACME);
    expect(lines).toEqual([
      "[kaiju-web] site branding unavailable (fetch failed); serving the last known branding",
    ]);
    // Retried 30 s after the failed attempt, not on every render.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    advance(BRANDING_CACHE_MS);
    await load();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("the first load waits at most the timeout, then serves the defaults", async () => {
    const { load, lines } = setup(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
      20,
    );
    const started = performance.now();
    expect(await load()).toEqual(DEFAULT_BRANDING);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(lines).toEqual([
      "[kaiju-web] site branding unavailable (timed out); serving the Kaiju defaults",
    ]);
  });

  it.each([
    [
      "a refused connection",
      async () => Promise.reject(new TypeError("fetch failed")),
      /fetch failed/,
    ],
    ["an HTTP error", async () => json({ error: "nope" }, 503), /HTTP 503/],
    ["a body off the schema", async () => json({ ...ACME, css: "x" }), /schema/],
    ["not JSON", async () => new Response("<html>"), /JSON|Unexpected/],
    [
      "an off-site asset URL",
      async () => json({ ...ACME, favicon: "https://evil.example/x.ico" }),
      /same-origin/,
    ],
    [
      "a protocol-relative logo",
      async () => json({ ...ACME, logo: { url: "//evil.example/x" } }),
      /same-origin/,
    ],
  ])("falls back on %s", async (_name, respond, reason) => {
    const { load, lines } = setup(respond);
    expect(await load()).toEqual(DEFAULT_BRANDING);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(reason);
  });

  it("with nothing known, caches a failure for 30 s and logs at most once a minute", async () => {
    let up = false;
    const { load, fetchMock, lines, advance } = setup(async () =>
      up ? json(ACME) : Promise.reject(new TypeError("fetch failed")),
    );
    expect(await load()).toEqual(DEFAULT_BRANDING);
    expect(await load()).toEqual(DEFAULT_BRANDING);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    advance(BRANDING_CACHE_MS);
    await load();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lines).toHaveLength(1);
    advance(BRANDING_LOG_INTERVAL_MS - BRANDING_CACHE_MS);
    await load();
    expect(lines).toHaveLength(2);
    up = true;
    advance(BRANDING_CACHE_MS);
    expect(await load()).toEqual(ACME);
    expect(lines).toHaveLength(2);
  });

  it("without a server URL serves the defaults and never fetches or logs", async () => {
    const fetchMock = vi.fn();
    const lines: string[] = [];
    const load = createBrandingLoader({
      serverUrl: null,
      fetch: fetchMock as unknown as typeof fetch,
      log: (l) => lines.push(l),
    });
    expect(await load()).toEqual(DEFAULT_BRANDING);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });
});

describe("invalidating the branding (KOBE-501)", () => {
  it("refetches at once, inside the 30 s cache, and serves the new value", async () => {
    let body: SiteBranding = ACME;
    const { load, fetchMock } = setup(async () => json(body));
    expect(await load()).toEqual(ACME);
    body = { ...ACME, appName: "Acme Data" };
    await load.invalidate();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await load()).appName).toBe("Acme Data");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("starts a new fetch after one already in flight (that one may predate the change)", async () => {
    let release: (r: Response) => void = () => undefined;
    let calls = 0;
    const { load, fetchMock } = setup(() => {
      calls += 1;
      return calls === 1
        ? new Promise<Response>((r) => (release = r))
        : Promise.resolve(json({ ...ACME, appName: "Fresh" }));
    });
    const first = load();
    const invalidated = load.invalidate();
    release(json(ACME));
    await first;
    await invalidated;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await load()).appName).toBe("Fresh");
  });

  it("keeps the last good value when the refetch fails", async () => {
    let fail = false;
    const { load } = setup(async () => (fail ? json({}, 500) : json(ACME)));
    await load();
    fail = true;
    await load.invalidate();
    expect(await load()).toEqual(ACME);
  });
});

describe("the inline logo (KOBE-562)", () => {
  const INLINE = "/v1/site/branding/assets/logo?inline=1&v=12";
  const THEMED: SiteBranding = {
    ...ACME,
    logoThemeColor: true,
    logo: { url: "/v1/site/branding/assets/logo?v=ab", inline: INLINE },
  };
  const MARKUP =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" fill="currentColor"><path d="M0 0h1v1z"/></svg>';
  const svgResponse = (body: string, type = "image/svg+xml") =>
    new Response(body, { status: 200, headers: { "content-type": type } });

  it("fetches the variant once by its URL and hands its markup to the pages", async () => {
    const { load, fetchMock, advance } = setup(async (url) =>
      url.endsWith(INLINE) ? svgResponse(MARKUP) : json(THEMED),
    );
    expect(await load()).toEqual({ ...THEMED, logoSvg: MARKUP });
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`http://kaiju-server${INLINE}`);
    advance(BRANDING_CACHE_MS);
    await load();
    await flush();
    // The branding is refetched, the variant (named by its hash) is not.
    expect(fetchMock.mock.calls.map(([url]) => url).filter((u) => u.endsWith(INLINE))).toHaveLength(
      1,
    );
  });

  it.each([
    ["a hostile body", svgResponse('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
    ["another type", svgResponse(MARKUP, "text/html")],
    ["a failed request", new Response("", { status: 404 })],
  ])("shows the logo as an image after %s, logged", async (_name, response) => {
    const { load, lines } = setup(async (url) => (url.endsWith(INLINE) ? response : json(THEMED)));
    const branding = await load();
    expect(branding.logo).toEqual({ url: "/v1/site/branding/assets/logo?v=ab" });
    expect(branding).not.toHaveProperty("logoSvg");
    expect(lines[0]).toMatch(/inline logo unavailable/);
  });

  it("refuses an inline URL that is not a same-origin path", async () => {
    const { load } = setup(async () =>
      json({ ...THEMED, logo: { ...THEMED.logo, inline: "https://evil.test/x.svg" } }),
    );
    expect(await load()).toEqual(DEFAULT_BRANDING);
  });
});
