import { describe, expect, it } from "vitest";
import {
  readSiteApi,
  sessionFileWarning,
  siteApi,
  siteApiWarning,
  SiteApiError,
  type Fetch,
} from "./site-api.js";

const TOKEN = "s3ss10nT0ken.abcDEF%2Bsig%3D";

interface Call {
  readonly url: string;
  readonly redirect: RequestInit["redirect"];
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

function recorder(answer: (call: Call) => Response): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: Fetch = (url, init) => {
    const call = {
      url,
      redirect: init.redirect,
      method: init.method ?? "GET",
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return Promise.resolve(answer(call));
  };
  return { fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("readSiteApi (KOBE-797)", () => {
  const env = { KAIJU_PUBLIC_URL: "https://kaiju.example.com", KAIJU_SESSION_TOKEN: TOKEN };

  it("reads the site's URL and a Site admin's session token", () => {
    expect(readSiteApi(env, () => "")).toEqual({
      url: "https://kaiju.example.com",
      apiUrl: "https://kaiju.example.com",
      sessionToken: TOKEN,
    });
  });

  it("reads the token from a file, trimmed, and accepts a pasted cookie pair", () => {
    const read = (path: string) =>
      path === "/run/kaiju/session" ? `__Secure-better-auth.session_token=${TOKEN}\n` : "";
    expect(
      readSiteApi(
        {
          KAIJU_PUBLIC_URL: "https://kaiju.example.com/",
          KAIJU_SESSION_TOKEN_FILE: "/run/kaiju/session",
        },
        read,
      ),
    ).toEqual({
      url: "https://kaiju.example.com",
      apiUrl: "https://kaiju.example.com",
      sessionToken: TOKEN,
    });
  });

  it("refuses a missing or malformed setting without echoing the token", () => {
    expect(() => readSiteApi({ KAIJU_SESSION_TOKEN: TOKEN }, () => "")).toThrow(/KAIJU_PUBLIC_URL/);
    expect(() =>
      readSiteApi({ ...env, KAIJU_PUBLIC_URL: "https://ops:pw@kaiju.example.com" }, () => ""),
    ).toThrow(/KAIJU_PUBLIC_URL/);
    expect(() =>
      readSiteApi({ ...env, KAIJU_PUBLIC_URL: "ftp://kaiju.example.com" }, () => ""),
    ).toThrow(/KAIJU_PUBLIC_URL/);
    expect(() => readSiteApi({ KAIJU_PUBLIC_URL: env.KAIJU_PUBLIC_URL }, () => "")).toThrow(
      /KAIJU_SESSION_TOKEN_FILE/,
    );
    expect(() => readSiteApi({ ...env, KAIJU_SESSION_TOKEN_FILE: "/f" }, () => TOKEN)).toThrow(
      /not both/,
    );
    for (const bad of [`${TOKEN}; other=1`, `${TOKEN}\r\nX-Evil: 1`, "short", `a b${TOKEN}`]) {
      let message = "";
      try {
        readSiteApi({ ...env, KAIJU_SESSION_TOKEN: bad }, () => "");
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, bad).toMatch(/KAIJU_SESSION_TOKEN/);
      expect(message).not.toContain(TOKEN);
    }
    expect(() =>
      readSiteApi(
        { KAIJU_PUBLIC_URL: env.KAIJU_PUBLIC_URL, KAIJU_SESSION_TOKEN_FILE: "/nope" },
        () => {
          throw new Error("ENOENT");
        },
      ),
    ).toThrow(/could not be read/);
  });

  it("sends requests to KAIJU_API_URL (a port-forward) while Origin stays the public URL (review L1)", () => {
    expect(readSiteApi({ ...env, KAIJU_API_URL: "http://localhost:8080" }, () => "")).toMatchObject(
      { url: "https://kaiju.example.com", apiUrl: "http://localhost:8080" },
    );
    expect(() =>
      readSiteApi({ ...env, KAIJU_API_URL: "http://localhost:8080/v1" }, () => ""),
    ).toThrow(/KAIJU_API_URL/);
  });

  it("refuses plain http to another host unless --insecure-http (review L2)", () => {
    const http = { ...env, KAIJU_PUBLIC_URL: "http://kaiju.example.com" };
    expect(() => readSiteApi(http, () => "")).toThrow(/--insecure-http/);
    expect(() => readSiteApi({ ...env, KAIJU_API_URL: "http://10.0.0.5:8080" }, () => "")).toThrow(
      /--insecure-http/,
    );
    expect(readSiteApi(http, () => "", { insecureHttp: true })).toMatchObject({
      apiUrl: "http://kaiju.example.com",
    });
    for (const local of ["http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"]) {
      expect(readSiteApi({ ...env, KAIJU_API_URL: local }, () => "").apiUrl, local).toBe(local);
    }
  });

  it("warns when the token file is readable by group or others (review L3)", () => {
    const fileEnv = { KAIJU_SESSION_TOKEN_FILE: "/run/kaiju/session" };
    expect(sessionFileWarning(fileEnv, () => 0o600)).toBeNull();
    expect(sessionFileWarning(fileEnv, () => 0o644)).toMatch(/chmod 600/);
    expect(sessionFileWarning({}, () => 0o644)).toBeNull();
    expect(
      sessionFileWarning(fileEnv, () => {
        throw new Error("ENOENT");
      }),
    ).toBeNull();
  });

  it("warns when the token would cross the network without TLS", () => {
    expect(siteApiWarning("https://kaiju.example.com")).toBeNull();
    expect(siteApiWarning("http://localhost:8080")).toBeNull();
    expect(siteApiWarning("http://kaiju.example.com")).toMatch(/without TLS/);
  });
});

describe("siteApi", () => {
  const settings = { url: "https://kaiju.example.com", sessionToken: TOKEN };

  it("sends the session cookie, and the site's Origin on a POST (the CSRF check)", async () => {
    const r = recorder(() => json(200, { ok: true }));
    const api = siteApi(settings, r.fetch);
    expect(await api.get("/v1/site/teams")).toEqual({ ok: true });
    await api.post("/v1/site/teams/x/deletion/confirm");
    expect(r.calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", "https://kaiju.example.com/v1/site/teams"],
      ["POST", "https://kaiju.example.com/v1/site/teams/x/deletion/confirm"],
    ]);
    for (const c of r.calls) {
      expect(c.headers.cookie).toBe(
        `better-auth.session_token=${TOKEN}; __Secure-better-auth.session_token=${TOKEN}`,
      );
    }
    expect(r.calls[0]?.headers.origin).toBeUndefined();
    expect(r.calls[1]?.headers.origin).toBe("https://kaiju.example.com");
    // Never follow a redirect (review L4): a 30x elsewhere must not take the cookie along.
    for (const c of r.calls) expect(c.redirect, c.url).toBe("error");
  });

  it("sends to apiUrl with the public URL as Origin, and explains a refused origin", async () => {
    const r = recorder(() =>
      json(403, { code: "forbidden_origin", message: "Cross-origin request rejected." }),
    );
    const api = siteApi({ ...settings, apiUrl: "http://localhost:8080" }, r.fetch);
    await expect(api.post("/v1/site/teams/x/deletion/confirm")).rejects.toThrow(
      /KAIJU_PUBLIC_URL must be exactly the site's public URL/,
    );
    expect(r.calls[0]?.url).toBe("http://localhost:8080/v1/site/teams/x/deletion/confirm");
    expect(r.calls[0]?.headers.origin).toBe("https://kaiju.example.com");
  });

  it("turns refusals into errors with the server's code and message, never the token", async () => {
    const r = recorder((c) =>
      c.url.endsWith("/a")
        ? json(401, { code: "unauthenticated", message: "Sign in to continue." })
        : c.url.endsWith("/b")
          ? json(403, { code: "not_allowed", message: "Only the Site owner can confirm." })
          : new Response("<html>bad gateway</html>", { status: 502 }),
    );
    const api = siteApi(settings, r.fetch);
    const caught = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (err) {
        return err as SiteApiError;
      }
      throw new Error("no error");
    };
    const a = await caught(api.get("/a"));
    expect(a).toBeInstanceOf(SiteApiError);
    expect(a).toMatchObject({ status: 401, code: "unauthenticated" });
    expect(a.message).toMatch(/session/i);
    const b = await caught(api.post("/b"));
    expect(b).toMatchObject({ status: 403, code: "not_allowed" });
    expect(b.message).toContain("Only the Site owner can confirm.");
    const c = await caught(api.get("/c"));
    expect(c).toMatchObject({ status: 502, code: "http_502" });
    for (const e of [a, b, c]) expect(e.message).not.toContain(TOKEN);
  });

  it("names the site when it cannot be reached", async () => {
    const api = siteApi(settings, () =>
      Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })),
    );
    await expect(api.get("/v1/site/teams")).rejects.toMatchObject({
      code: "unreachable",
      message: expect.stringMatching(/Could not reach https:\/\/kaiju\.example\.com: ECONNREFUSED/),
    });
  });
});
