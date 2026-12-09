import type { OutboundFrame } from "./encode.js";
import type { PaceLane } from "./pacer.js";

/**
 * Which pacer lane an outbound frame takes (KOBE-953). Control: the frames the agent or Pi waits on
 * with a timeout, i.e. the wire's own (hello, heartbeats, errors, token renewal) and every frame
 * that names a `tool_call_id` (the `policy.check` of a call and the requests its tool sends after
 * the decision; the policy extension gives up after 60 s, a tool after 30 s). Bulk: everything
 * else, in its original order: `pi.event` (live and replayed), `trace.spans`, and the frames whose
 * order against the events matters (`command.result`, `pi.exited`, `repo.status`, sync notes,
 * notebook output, compaction results, UI requests).
 */
const WIRE_CONTROL: ReadonlySet<string> = new Set<OutboundFrame["type"]>([
  "hello",
  "ping",
  "pong",
  "error",
  "session.renew",
]);

export function laneOf(frame: OutboundFrame): PaceLane {
  if (WIRE_CONTROL.has(frame.type)) return "control";
  return typeof (frame as { tool_call_id?: unknown }).tool_call_id === "string"
    ? "control"
    : "bulk";
}
