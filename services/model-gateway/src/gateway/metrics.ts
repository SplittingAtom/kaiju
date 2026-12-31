import { kaijuMetrics } from "@kaiju/telemetry";
import type { CallContext } from "../seams.js";
import type { UsageReading } from "../usage/meter.js";
import type { FirstByte } from "./forward.js";

/**
 * Model call metrics (KOBE-854). The model id comes from the request, so a sandbox could make
 * one up: it is a label only once Bifrost accepted the call (2xx: the id is in the site catalog
 * and the member's virtual key); refused calls carry `unlisted`. The provider is the id's
 * `provider/` prefix (Bifrost's naming), else `unknown`.
 */
export interface ModelCallFacts {
  readonly call: Pick<CallContext, "model" | "teamId">;
  readonly status: number;
  readonly aborted: boolean;
  readonly usage: UsageReading | undefined;
  readonly durationMs: number;
  /** The route's template (KOBE-1084). */
  readonly route: string;
  /** From the request's arrival to its first upstream request; undefined: never forwarded. */
  readonly overheadMs: number | undefined;
  readonly firstByte: FirstByte | undefined;
}

export function modelLabels(model: string | undefined, accepted: boolean) {
  if (!accepted || !model) return { provider: "unknown", model: "unlisted" };
  const slash = model.indexOf("/");
  return { provider: slash > 0 ? model.slice(0, slash) : "unknown", model };
}

function outcomeOf(status: number, aborted: boolean): string {
  if (aborted) return "aborted";
  if (status >= 200 && status < 300) return "ok";
  if (status === 429) return "rate_limited";
  if (status === 402) return "budget";
  if (status >= 500 || status === 0) return "upstream_error";
  return "refused";
}

export function recordModelCall(f: ModelCallFacts): void {
  const outcome = outcomeOf(f.status, f.aborted);
  const labels = modelLabels(f.call.model, f.status >= 200 && f.status < 300);
  kaijuMetrics.modelCalls.inc({ ...labels, outcome });
  kaijuMetrics.modelCallDuration.observe(labels, f.durationMs / 1000);
  if (f.overheadMs !== undefined) {
    kaijuMetrics.modelGatewayOverhead.observe({ route: f.route }, f.overheadMs / 1000);
  }
  if (f.firstByte) {
    const { kind, ms } = f.firstByte;
    kaijuMetrics.modelFirstByte.observe({ ...labels, kind }, ms / 1000);
  }
  if (outcome !== "ok") kaijuMetrics.modelErrors.inc({ ...labels, reason: outcome });
  if (f.usage) {
    const { input, output } = f.usage.counts;
    kaijuMetrics.modelTokens.inc({ ...labels, direction: "in" }, input, f.call.teamId);
    kaijuMetrics.modelTokens.inc({ ...labels, direction: "out" }, output, f.call.teamId);
    kaijuMetrics.modelCallTokens.observe({ direction: "in" }, input);
    kaijuMetrics.modelCallTokens.observe({ direction: "out" }, output);
  }
}
