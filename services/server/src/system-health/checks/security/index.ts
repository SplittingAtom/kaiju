import { sql, type KaijuDb } from "@kaiju/db";
import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import { docsFor, FAST_MS, notConfigured, plural, SLOW_MS, type Rated } from "../shared.js";
import type { TlsProbeResult } from "../sources.js";

/** The Security card's checks of SH-3 (KOBE-930, spec §4.5). `clock_skew` is SH-2's. */

// --- tls_expiry ------------------------------------------------------------------------------

export function rateTls(
  r: TlsProbeResult | undefined,
  now: Date,
  t: SystemHealthThresholds,
): Rated {
  if (r === undefined) return notConfigured("Public address is not HTTPS");
  if (!r.ok) {
    return r.reason === "invalid"
      ? { status: "red", label: "Certificate not valid for the public address" }
      : { status: "unknown", label: "Couldn't reach the public address" };
  }
  const leftMs = r.validTo.getTime() - now.getTime();
  if (leftMs <= 0) return { status: "red", label: "Certificate expired" };
  const days = Math.floor(leftMs / 86_400_000);
  const value = plural(days, "day");
  const label = `Certificate valid for ${value}`;
  if (days < t.tls_expiry.daysRed) return { status: "red", label, value };
  if (days < t.tls_expiry.daysYellow) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

export const tlsExpiryCheck: SystemCheckDef = {
  id: "tls_expiry",
  title: "TLS certificate",
  card: "security",
  intervalMs: SLOW_MS,
  href: null,
  docs: docsFor("tls_expiry"),
  threshold: ({ tls_expiry: x }) =>
    `Problem: invalid or under ${x.daysRed} days left; warning: under ${x.daysYellow} days`,
  run: async (ctx) =>
    rateTls(
      ctx.tls === undefined ? undefined : await ctx.tls(),
      ctx.now,
      ctx.thresholds ?? DEFAULT_THRESHOLDS,
    ),
};

// --- break_glass -----------------------------------------------------------------------------

/** Approved break-glass grants still open (Workspace and Site-wide; index `*_open_idx`). */
export const ACTIVE_BREAK_GLASS_QUERY = sql`
  SELECT (SELECT count(*) FROM break_glass_grants
           WHERE status = 'approved' AND expires_at > now() AND ended_at IS NULL)::int
       + (SELECT count(*) FROM site_break_glass_grants
           WHERE status = 'approved' AND expires_at > now() AND ended_at IS NULL)::int AS n`;

export async function readBreakGlass(db: KaijuDb): Promise<number> {
  const res = await db.execute<{ n: number }>(ACTIVE_BREAK_GLASS_QUERY);
  return Number(res.rows[0]?.n ?? 0);
}

/** Informational: an open grant is yellow, never red. */
export function rateBreakGlass(active: number): Rated {
  if (active === 0) return { status: "green", label: "No break-glass access open" };
  return {
    status: "yellow",
    label: `${plural(active, "break-glass grant")} open`,
    value: String(active),
  };
}

export const breakGlassCheck: SystemCheckDef = {
  id: "break_glass",
  title: "Break-glass access",
  card: "security",
  intervalMs: FAST_MS,
  href: "/admin/site/break-glass",
  docs: docsFor("break_glass"),
  threshold: () => "Warning: any break-glass grant open (never a problem)",
  run: async (ctx) => rateBreakGlass(await readBreakGlass(ctx.db)),
};

// --- sso (stub) ------------------------------------------------------------------------------

/**
 * Stubbed until KOBE-626/631 give it an OIDC discovery fetch and a SCIM sync record: not
 * configured (KOBE-948), so it never holds the Security card or the overall status off green.
 */
export const ssoCheck: SystemCheckDef = {
  id: "sso",
  title: "Single sign-on",
  card: "security",
  intervalMs: SLOW_MS,
  href: "/admin/site/sso",
  docs: docsFor("sso"),
  threshold: () => "Problem: discovery fails; warning: no SCIM sync in 24 h",
  run: async () => notConfigured("Single sign-on check not available yet"),
};

export const SECURITY_CHECKS: readonly SystemCheckDef[] = [
  tlsExpiryCheck,
  breakGlassCheck,
  ssoCheck,
];
