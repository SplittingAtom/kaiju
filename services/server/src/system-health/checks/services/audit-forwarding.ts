import { readForwardingHealth, type DestinationHealth } from "../../../audit/forward/state.js";
import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import { docsFor, duration, FAST_MS, notConfigured, toDate, type Rated } from "../shared.js";

/**
 * Audit forwarding (KOBE-930, spec §4.4): per configured destination, how long events have waited
 * since its last delivery, and whether its exports keep failing (`failing`: 5 in a row, as the
 * Audit forwarding page shows). The destination's stored error is never read into the label.
 */

export type ForwardingFacts = readonly Pick<
  DestinationHealth,
  "destination" | "status" | "behind" | "lastSuccessAt"
>[];

const RANK = { green: 0, yellow: 1, red: 2 } as const;

export function rateForwarding(
  destinations: ForwardingFacts | null,
  now: Date,
  t: SystemHealthThresholds,
): Rated {
  if (destinations === null) return { status: "unknown", label: "Not checked" };
  if (destinations.length === 0) return notConfigured("No forwarding destination set");
  let worst: Rated = { status: "green", label: "Up to date" };
  const set = (r: Rated & { status: keyof typeof RANK }) => {
    if (RANK[r.status] > RANK[worst.status as keyof typeof RANK]) worst = r;
  };
  for (const d of destinations) {
    const name = d.destination === "otlp" ? "OTLP" : "Syslog";
    if (d.status === "failing") {
      set({ status: "red", label: `${name}: exports failing` });
      continue;
    }
    if (d.status === "pending") {
      set({ status: "yellow", label: `${name}: not started yet` });
      continue;
    }
    if (!d.behind) continue;
    const last = toDate(d.lastSuccessAt);
    const lagMs = last === null ? Infinity : now.getTime() - last.getTime();
    const label = `${name}: ${d.behind} events waiting, last delivery ${last === null ? "never" : `${duration(lagMs)} ago`}`;
    if (lagMs > t.audit_forwarding.lagMinutesRed * 60_000) set({ status: "red", label });
    else if (lagMs > t.audit_forwarding.lagMinutesYellow * 60_000 || d.status === "retrying") {
      set({ status: "yellow", label });
    }
  }
  return worst;
}

export const auditForwardingCheck: SystemCheckDef = {
  id: "audit_forwarding",
  title: "Audit forwarding",
  card: "services",
  intervalMs: FAST_MS,
  href: "/admin/site/audit-forwarding",
  docs: docsFor("audit_forwarding"),
  threshold: ({ audit_forwarding: a }) =>
    `Problem: exports failing or no delivery for ${a.lagMinutesRed} min; warning: ${a.lagMinutesYellow} min`,
  async run(ctx) {
    const configured = ctx.auditForwarding;
    const t = ctx.thresholds ?? DEFAULT_THRESHOLDS;
    if (configured === undefined) return rateForwarding(null, ctx.now, t);
    if (configured.length === 0) return rateForwarding([], ctx.now, t);
    const health = await readForwardingHealth(ctx.db, configured);
    return rateForwarding(health.destinations, ctx.now, t);
  },
};
