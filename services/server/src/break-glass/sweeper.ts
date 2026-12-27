import { countBackgroundFailure } from "@kaiju/telemetry";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import { deliverBreakGlassNotifications } from "./outbox.js";
import { expireDueGrants } from "./store.js";
import { deliverSiteBreakGlassNotifications } from "../site-break-glass/outbox.js";
import { expireDueSiteGrants } from "../site-break-glass/store.js";

/** How often each replica records ended grants and retries notifications. Access itself ends at `expires_at`, not here. */
export const BREAK_GLASS_SWEEP_INTERVAL_MS = 60_000;

/**
 * Records `governance.break_glass.expired` for grants whose window ended (and requests that lapsed
 * undecided), then delivers every due notification, including retries of earlier failures (D10:
 * auto-expiring, notified). Runs on every replica; rows are claimed with SKIP LOCKED, so each
 * expiry is recorded once; emails are delivered at least once (see outbox.ts).
 */
export async function sweepBreakGlass(deps: ServerDeps): Promise<number> {
  const expired = await expireDueGrants(deps.database.db);
  // Site-level grants on portable memories (KOBE-648): same sweep, same rules.
  const expiredSite = await expireDueSiteGrants(deps.database.db);
  await deliverBreakGlassNotifications(deps);
  await deliverSiteBreakGlassNotifications(deps);
  return expired.length + expiredSite.length;
}

export class BreakGlassSweeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** The pass in flight (never rejects): `stop()` waits for it (KOBE-709). */
  private current: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ServerDeps) {}

  start(): void {
    const run = () => {
      if (this.running) return;
      this.running = true;
      this.current = sweepBreakGlass(this.deps)
        .catch((err: unknown) => {
          countBackgroundFailure("break-glass");
          logger.error({ err }, "break-glass expiry sweep failed");
        })
        .finally(() => {
          this.running = false;
        });
    };
    run();
    this.timer ??= setInterval(run, BREAK_GLASS_SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): Promise<unknown> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    return this.current;
  }
}
