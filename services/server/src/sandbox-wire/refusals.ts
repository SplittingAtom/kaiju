import type { SandboxCloseReason, SandboxErrorCode } from "@kaiju/protocol/sandbox-wire";
import { kaijuMetrics } from "@kaiju/telemetry";

/**
 * `kaiju_sandbox_wire_refusals_total{reason}` (KOBE-1107): what the server refused on the sandbox
 * wire, a closed enum (docs/metrics.md), never an id or free text. Three places count: the
 * WebSocket upgrade (gateway.ts), an `error` frame answering a frame it refused, and a close that
 * refuses the connection. A lease violation counts once, as `lease_violation`.
 */

/** The upgrade's refusal (gateway.ts `no(status, reason)`) → its label value. */
const UPGRADE_REASONS: Readonly<Record<string, string>> = {
  "bad url": "bad_url",
  path: "wrong_path",
  forwarded: "forwarded",
  rate: "rate_limited",
  subprotocol: "subprotocol",
  capacity: "capacity",
  "no token": "no_token",
  token: "invalid_token",
  "not live": "not_live",
  "not allowed": "not_allowed",
};

/** `error` frame codes that refuse a sandbox's frame (the others report a failure of ours). */
const FRAME_REFUSALS: ReadonlySet<SandboxErrorCode> = new Set<SandboxErrorCode>([
  "malformed_frame",
  "unknown_type",
  "unknown_thread",
  "unknown_run",
  "run_not_active",
  "frame_too_large",
]);

/** Closes that refuse the connection (not routine ones: replaced, hibernating, timeouts). */
const CLOSE_REFUSALS: ReadonlySet<string> = new Set<SandboxCloseReason>([
  "unauthorized",
  "unsupported_version",
  "protocol_error",
  "lease_violation",
]);

export const SANDBOX_WIRE_REFUSAL_REASONS: readonly string[] = [
  ...new Set([...Object.values(UPGRADE_REASONS), "other", ...FRAME_REFUSALS, ...CLOSE_REFUSALS]),
];

const count = (reason: string) => kaijuMetrics.sandboxWireRefusals.inc({ reason });

export function countUpgradeRefusal(reason: string): void {
  count(UPGRADE_REASONS[reason] ?? "other");
}

export function countFrameRefusal(code: SandboxErrorCode): void {
  if (FRAME_REFUSALS.has(code)) count(code);
}

export function countCloseRefusal(reason: SandboxCloseReason | "internal"): void {
  if (CLOSE_REFUSALS.has(reason)) count(reason);
}
