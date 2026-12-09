import { Hono } from "hono";
import type { KaijuDb } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import { parseBody } from "../http/request.js";
import { countRateLimitHit, refundRateLimitHit } from "../rate-limit.js";
import type { SystemHealthHandle } from "../system-health/handle.js";
import { readHealthPage, type HealthPage } from "../system-health/page.js";
import {
  clearTestOverride,
  overrideChecks,
  readTestOverride,
  testOverrideInput,
  writeTestOverride,
} from "../system-health/test-override.js";

/**
 * Site console → System → System health (KOBE-931, spec §3, §5.3, §8), `site.health.view` (Owner
 * and Admins). `GET /` is the page (read from the runner's tables: viewing runs no check),
 * `GET /details` the Details tables, `POST /refresh` re-runs the fast checks now (at most once per
 * 30 s for the whole Site; inside that window, or while another replica's pass holds the runner
 * lock, it answers the latest results with `refreshed: false`, and only a pass that ran starts the
 * window, KOBE-951). Viewing and Refresh are reads and not audited.
 *
 * Test installs only (`systemHealth.testOverrides.enabled`): `PUT` and `DELETE /test-override` set
 * and clear a short-lived threshold override (`test-override.ts`), audited; otherwise 404.
 */

/** Refresh: once per this window per Site (spec §5.3). */
export const REFRESH_WINDOW_MS = 30_000;
export const REFRESH_BUCKET = "system-health-refresh";

export interface SystemHealthBody extends HealthPage {
  readonly refreshSeconds: number;
  /** Only on a test install with the override routes on: the override in force, or null. */
  readonly testOverride?: { readonly checks: readonly string[]; readonly expiresAt: string } | null;
}

async function body(
  db: KaijuDb,
  handle: SystemHealthHandle,
  now: Date = new Date(),
): Promise<SystemHealthBody> {
  const page = await readHealthPage(db, now, await handle.thresholds(now));
  const base = { ...page, refreshSeconds: REFRESH_WINDOW_MS / 1000 };
  if (!handle.testOverrides) return base;
  const o = await readTestOverride(db, now);
  return {
    ...base,
    testOverride: o === null ? null : { checks: overrideChecks(o), expiresAt: o.expiresAt },
  };
}

export function siteSystemHealthRoutes(
  db: KaijuDb,
  handle: SystemHealthHandle,
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use(requireSitePermission("site.health.view"));

  app.get("/", async (c) => c.json(await body(db, handle)));

  app.get("/details", async (c) => c.json(await handle.details()));

  app.post("/refresh", async (c) => {
    // The window counts passes that ran (KOBE-951): a click that runs nothing (inside the window,
    // or another replica holds the runner lock) gives its hit back, so it never blocks the next.
    const key = `${REFRESH_BUCKET}:site`;
    const hit = await countRateLimitHit(db, key, { windowMs: REFRESH_WINDOW_MS });
    let refreshed = false;
    try {
      if (hit.count <= 1) refreshed = (await handle.refresh({ kind: "refresh" })).ran;
    } finally {
      if (!refreshed) await refundRateLimitHit(db, key, hit.windowStart);
    }
    return c.json({ ...(await body(db, handle)), refreshed });
  });

  const overrides = new Hono<{ Variables: AuthVariables }>();
  overrides.use(async (c, next) => {
    if (!handle.testOverrides) return c.json({ code: "not_found", message: "Not found." }, 404);
    await next();
  });
  overrides.use(requireSitePermission("site.settings.manage"));

  overrides.put("/", async (c) => {
    const input = await parseBody(c, testOverrideInput);
    if (!input) return c.json({ code: "invalid_request", message: "Check the override." }, 400);
    const now = new Date();
    let checks: string[];
    try {
      checks = await db.transaction(async (tx) => {
        const stored = await writeTestOverride(tx, handle.helmThresholds, input, now);
        const ids = overrideChecks(stored);
        const minutes = Math.round((Date.parse(stored.expiresAt) - now.getTime()) / 60_000);
        await recordAudit(tx, {
          action: "site.system_health.test_override",
          target: { checks: ids, minutes },
        });
        return ids;
      });
    } catch (err) {
      if (err instanceof Error && /is invalid/.test(err.message)) {
        return c.json({ code: "invalid_request", message: err.message }, 400);
      }
      throw err;
    }
    await handle.refresh({ kind: "only", ids: checks });
    return c.json(await body(db, handle));
  });

  overrides.delete("/", async (c) => {
    const now = new Date();
    const removed = await db.transaction(async (tx) => {
      const before = await clearTestOverride(tx, now);
      if (before !== null) {
        await recordAudit(tx, {
          action: "site.system_health.test_override",
          target: { checks: overrideChecks(before), minutes: 0 },
        });
      }
      return before;
    });
    if (removed !== null) await handle.refresh({ kind: "only", ids: overrideChecks(removed) });
    return c.json(await body(db, handle));
  });

  app.route("/test-override", overrides);
  return app;
}
