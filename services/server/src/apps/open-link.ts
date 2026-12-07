import { connectors, eq, withTeam } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { memberApp } from "./catalog.js";
import type { AppCallDeps, BrowserPrincipal } from "./call.js";

/**
 * An MCP App's `ui/open-link` (KOBE-656, decided by Chris 2026-12-06). The browser has already
 * checked the URL's shape and a recent user gesture in the app's frame; the server decides:
 *
 * - the app must be live for the member (MA8), as for its calls;
 * - an https URL whose origin is in the connector's link allowlist (`connectors.link_origins`,
 *   set by site admins next to the template pins) opens at once;
 * - any other https URL needs the member's confirmation in Kaiju's dialog (`confirm`), and opens
 *   only when the request comes back `confirmed`.
 *
 * The browser asks first, opens the tab only when the answer is `open` and the page still holds
 * the member's activation, then reports it (`opened`). Only a reported open is audited
 * (`mcp.app_link_opened`): team, member, connector, template and the destination host only,
 * never the path or query. A question, a Cancel or a blocked tab is not.
 */
export const LINK_URL_MAX = 2048;

export type LinkUrlCheck = { readonly ok: true; readonly url: URL } | { readonly ok: false };

/** https only, absolute, no userinfo, at most {@link LINK_URL_MAX} characters. */
export function checkLinkUrl(value: string): LinkUrlCheck {
  if (value.length === 0 || value.length > LINK_URL_MAX) return { ok: false };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return { ok: false };
  if (url.hostname === "") return { ok: false };
  return { ok: true, url };
}

/**
 * Whether `url` (already checked) is under one of `origins` (each `https://[*.]host[:port]`): the
 * exact host, or for `*.host` any subdomain of it (never the bare domain), on the same port (none
 * means 443).
 */
export function linkOriginAllowed(url: URL, origins: readonly string[]): boolean {
  const host = url.hostname;
  const port = url.port === "" ? "443" : url.port;
  return origins.some((origin) => {
    const match = /^https:\/\/(\*\.)?([^:/]+)(?::(\d+))?$/.exec(origin);
    if (!match) return false;
    const [, wildcard, base = "", originPort = "443"] = match;
    if (originPort !== port) return false;
    return wildcard ? host.endsWith(`.${base}`) : host === base;
  });
}

export type OpenLinkOutcome =
  | { readonly ok: true; readonly decision: "open" | "confirm"; readonly host: string }
  | {
      readonly ok: false;
      readonly status: 404 | 422;
      readonly code: "app_not_available" | "invalid_url";
      readonly message: string;
    };

export async function openAppLink(
  deps: Pick<AppCallDeps, "db">,
  p: BrowserPrincipal,
  appId: string,
  request: {
    readonly url: string;
    readonly confirmed: boolean;
    /** The browser opened the tab (review 4): only then is the open recorded. */
    readonly opened: boolean;
  },
): Promise<OpenLinkOutcome> {
  const checked = checkLinkUrl(request.url);
  if (!checked.ok) {
    return {
      ok: false,
      status: 422,
      code: "invalid_url",
      message: "Apps may open only https links without a user name or password.",
    };
  }
  const app = await memberApp(deps.db, p.teamId, p.userId, appId);
  if (!app) {
    return {
      ok: false,
      status: 404,
      code: "app_not_available",
      message: "This app is not available to you in this team.",
    };
  }
  const host = checked.url.host;
  const [row] = await deps.db
    .select({ origins: connectors.linkOrigins })
    .from(connectors)
    .where(eq(connectors.id, app.connector.id));
  const allowed = linkOriginAllowed(checked.url, row?.origins ?? []);
  if (!allowed && !request.confirmed) return { ok: true, decision: "confirm", host };
  if (!request.opened) return { ok: true, decision: "open", host };
  await withTeam(deps.db, p.teamId, (tx) =>
    recordAudit(tx, {
      action: "mcp.app_link_opened",
      teamId: p.teamId,
      actor: { kind: "user", id: p.userId },
      target: {
        connectorId: app.connector.id,
        userId: p.userId,
        uri: app.uri,
        templateSha256: app.sha256,
        host,
        via: allowed ? "allowlist" : "confirmed",
      },
    }),
  );
  return { ok: true, decision: "open", host };
}
