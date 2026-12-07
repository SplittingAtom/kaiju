import { describe, expect, it } from "vitest";
import { checkLinkUrl, linkOriginAllowed, LINK_URL_MAX } from "./open-link.js";

/** KOBE-656: the URL rules and the allowlist match of an app's `ui/open-link`. */
describe("checkLinkUrl (ac-2)", () => {
  it("accepts an absolute https URL", () => {
    expect(checkLinkUrl("https://a.app.example.com/x?y=1#z").ok).toBe(true);
  });

  it.each([
    ["http", "http://example.com"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/html,<p>x</p>"],
    ["blob", "blob:https://example.com/1"],
    ["file", "file:///etc/passwd"],
    ["relative", "/v1/team/apps"],
    ["scheme-relative", "//example.com"],
    ["userinfo", "https://user:pw@example.com"],
    ["a user name", "https://user@example.com"],
    ["empty", ""],
    ["too long", `https://example.com/${"a".repeat(LINK_URL_MAX)}`],
  ])("refuses %s", (_, url) => {
    expect(checkLinkUrl(url).ok).toBe(false);
  });
});

describe("linkOriginAllowed (ac-3)", () => {
  const url = (u: string) => {
    const c = checkLinkUrl(u);
    if (!c.ok) throw new Error("bad url");
    return c.url;
  };
  const origins = [
    "https://*.app.foundry.example",
    "https://docs.example.com",
    "https://x.test:8443",
  ];

  it("matches an exact host, any subdomain of a wildcard, and an explicit port", () => {
    expect(linkOriginAllowed(url("https://docs.example.com/a"), origins)).toBe(true);
    expect(linkOriginAllowed(url("https://sales.app.foundry.example/"), origins)).toBe(true);
    expect(linkOriginAllowed(url("https://a.b.app.foundry.example/"), origins)).toBe(true);
    expect(linkOriginAllowed(url("https://X.test:8443/"), origins)).toBe(true);
  });

  it("does not match the bare wildcard domain, look-alikes, other ports or other hosts", () => {
    expect(linkOriginAllowed(url("https://app.foundry.example/"), origins)).toBe(false);
    expect(linkOriginAllowed(url("https://evilapp.foundry.example/"), origins)).toBe(false);
    expect(linkOriginAllowed(url("https://docs.example.com.evil.test/"), origins)).toBe(false);
    expect(linkOriginAllowed(url("https://docs.example.com:444/"), origins)).toBe(false);
    expect(linkOriginAllowed(url("https://x.test/"), origins)).toBe(false);
    expect(linkOriginAllowed(url("https://docs.example.com/"), [])).toBe(false);
  });
});
