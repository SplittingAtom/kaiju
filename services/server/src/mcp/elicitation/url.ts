/**
 * KOBE-986 (EL-5): which pages a connector may ask the member to open. Only https links, with no
 * user name or password in them, on the connector's own host (or a subdomain of it), or on an
 * origin the site admin allows for the connector (its link allowlist, `https://host`,
 * `https://*.host`, optionally with a port: the same list its MCP Apps open links from, KOBE-656).
 * Kaiju never opens the page itself and never adds anything of the member's session to it.
 */
export type UrlCheck =
  { readonly ok: true; readonly url: string; readonly domain: string } | { readonly ok: false };

const hostOf = (raw: string): string | undefined => {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return undefined;
  }
};

/** `https://host[:port]` or `https://*.host[:port]` (normalised, lowercase) against one URL. */
function originMatches(entry: string, url: URL): boolean {
  const match = /^https:\/\/(\*\.)?([^:/]+)(?::(\d{1,5}))?$/.exec(entry);
  if (!match) return false;
  const [, wildcard, host, port] = match;
  const urlPort = url.port === "" ? "443" : url.port;
  if ((port ?? "443") !== urlPort) return false;
  const hostname = url.hostname.toLowerCase();
  return wildcard === undefined ? hostname === host : hostname.endsWith(`.${host}`);
}

export function checkElicitationUrl(
  raw: string,
  connectorUrl: string,
  allowedOrigins: readonly string[],
): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return { ok: false };
  const host = url.hostname.toLowerCase();
  if (host === "" || /[^a-z0-9.-]/.test(host)) return { ok: false };
  const own = hostOf(connectorUrl);
  const onOwnHost = own !== undefined && (host === own || host.endsWith(`.${own}`));
  if (!onOwnHost && !allowedOrigins.some((o) => originMatches(o, url))) return { ok: false };
  return { ok: true, url: url.href, domain: host };
}
