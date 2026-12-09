import { z } from "zod";
import { kaijuTool } from "../../catalog.js";
import { clip } from "./shared.js";

/**
 * Site console › System health (`/v1/site/system-health`, `site.health.view`, KOBE-931, spec §9):
 * a read of each check's latest result. No Refresh tool: the page's Refresh stays in the console.
 * Labels and values are the checks' own fixed sentences (node names at most, never addresses,
 * URLs or raw errors, spec §8).
 */

const STATUS = z.enum(["green", "yellow", "red", "unknown", "not_configured"]);
const SUMMARY = z.enum(["green", "yellow", "red", "unknown"]);
const CARD = z.enum(["compute", "storage", "database", "services", "security"]);
const CHECKS_MAX = 100;

const row = z.object({
  id: z.string(),
  card: CARD,
  status: STATUS,
  label: z.string(),
  value: z.string().nullable(),
  checkedAt: z.string().nullable(),
});

export const siteSystemHealth = kaijuTool({
  name: "site_system_health",
  title: "Read system health",
  description:
    "Reads the Site's system health (Site console › System health): the overall status and each " +
    "check's id, card (compute, storage, database, services, security), status (green, yellow, " +
    "red, unknown, or not_configured: a feature not set up, never counted), one-line label, " +
    "measured value and when it was checked. Worst first within each card. Read only: it runs " +
    "no check.",
  scope: "site",
  permission: "site.health.view",
  readOnly: true,
  input: z.strictObject({}),
  output: z.strictObject({
    status: SUMMARY,
    checked_at: z.string().max(40).nullable(),
    checks: z
      .array(
        z.strictObject({
          id: z.string().max(64),
          card: CARD,
          status: STATUS,
          label: z.string().max(300),
          value: z.string().max(60).nullable(),
          checked_at: z.string().max(40).nullable(),
        }),
      )
      .max(CHECKS_MAX),
  }),
  route: () => ({ method: "GET", path: "/site/system-health" }),
  // Only the allowlisted fields are copied (no thresholds, links or history).
  reduce: (body) => {
    const a = z
      .object({ status: SUMMARY, checkedAt: z.string().nullable(), checks: z.array(row) })
      .parse(body);
    return {
      status: a.status,
      checked_at: a.checkedAt,
      checks: a.checks.slice(0, CHECKS_MAX).map((c) => ({
        id: clip(c.id, 64),
        card: c.card,
        status: c.status,
        label: clip(c.label, 300),
        value: c.value === null ? null : clip(c.value, 60),
        checked_at: c.checkedAt,
      })),
    };
  },
});
