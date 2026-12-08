import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import { docsFor, duration, FAST_MS, type Rated } from "../shared.js";
import type { AnchorVerification } from "../sources.js";

/**
 * The audit chain (KOBE-930, spec §4.3): reuses the audit anchor logger's verification (every
 * replica checks the rows appended since its last logged head every 5 minutes). Red once a
 * verification found the chain altered; yellow when no range was verified for too long (the
 * anchor job is stuck). Right after a start nothing is verified yet: measured from the start.
 */
export function rateAuditChain(
  v: AnchorVerification | undefined,
  now: Date,
  t: SystemHealthThresholds,
): Rated {
  if (v === undefined) return { status: "unknown", label: "Not checked" };
  if (v.broken) return { status: "red", label: "Audit chain altered: verification failed" };
  const since = v.verifiedAt ?? v.startedAt;
  const ageMs = now.getTime() - since.getTime();
  if (ageMs > t.audit_chain.unverifiedHoursYellow * 3_600_000) {
    return { status: "yellow", label: `Not verified for ${duration(ageMs)}` };
  }
  if (v.verifiedAt === null)
    return { status: "green", label: "Intact; first verification pending" };
  return { status: "green", label: "Intact", value: `verified ${duration(ageMs)} ago` };
}

export const auditChainCheck: SystemCheckDef = {
  id: "audit_chain",
  title: "Audit chain",
  card: "database",
  intervalMs: FAST_MS,
  href: "/admin/site/audit",
  docs: docsFor("audit_chain"),
  threshold: ({ audit_chain: a }) =>
    `Problem: the chain was altered; warning: not verified in ${a.unverifiedHoursYellow} h`,
  run: async (ctx) =>
    rateAuditChain(ctx.auditAnchor?.(), ctx.now, ctx.thresholds ?? DEFAULT_THRESHOLDS),
};
