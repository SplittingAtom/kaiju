import { z } from "zod";
import type { ListenClient } from "../pg-listen.js";

/**
 * KOBE-1023: Pi giving up on ONE connector call (`notifications/cancelled`) while its run goes
 * on. With several mcp-proxy replicas the cancel can land on a replica that does not hold the
 * upstream call; that replica tells the server, and the holder hears it on its next progress
 * report or run check (every 5 s at most) as the answer `ended`, then cancels upstream.
 *
 * Fan-out is Postgres `NOTIFY` (spec D16, no Redis): `cancel()` notifies, every server replica
 * LISTENs and keeps the cancel for `CALL_CANCEL_TTL_MS` in memory, bounded by `maxEntries`. A
 * cancel is a hint about a result that is discarded anyway, so a lost one costs only the
 * connector's own timeout. The key is the authenticated sandbox, the connector and the call's
 * JSON-RPC id (and thread), so a sandbox can only ever cancel its own calls. Payloads carry ids
 * only. An entry is consumed by the first report that sees it (the id may be reused later).
 */
export const CALL_CANCEL_CHANNEL = "kaiju_mcp_call_cancel";
export const CALL_CANCEL_TTL_MS = 30_000;
export const CALL_CANCEL_MAX_ENTRIES = 1_000;

/** The call as the proxy knows it: Pi's request id (and thread header) on the sandbox's route. */
export const callRefSchema = z.strictObject({
  request_id: z.union([z.string().min(1).max(128), z.number().int().safe()]),
  thread_id: z.string().min(1).max(64).optional(),
});
export type CallRef = z.infer<typeof callRefSchema>;

export interface CallCancelRegistry {
  /** Records the cancel here and sends it to the other replicas. Never throws. */
  cancel(sandboxId: string, connectorId: string, call: CallRef): Promise<void>;
  /** True once (consuming) when a cancel for the call was heard and has not expired. */
  take(sandboxId: string, connectorId: string, call: CallRef): boolean;
  close(): void;
}

export interface CallCancelOptions {
  readonly listen: Pick<ListenClient, "subscribe">;
  /** Sends one payload on the channel. */
  readonly send: (channel: string, payload: string) => Promise<void>;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly log?: { warn(obj: object, msg: string): void };
}

const keyOf = (sandboxId: string, connectorId: string, call: CallRef): string =>
  JSON.stringify([sandboxId, connectorId, call.thread_id ?? "", call.request_id]);

export function createCallCancelRegistry(options: CallCancelOptions): CallCancelRegistry {
  const now = options.now ?? Date.now;
  const ttl = options.ttlMs ?? CALL_CANCEL_TTL_MS;
  const max = options.maxEntries ?? CALL_CANCEL_MAX_ENTRIES;
  const heard = new Map<string, number>(); // key -> expiry; insertion order = age

  const prune = (): void => {
    const t = now();
    for (const [key, expires] of heard) {
      if (expires > t) break;
      heard.delete(key);
    }
    while (heard.size >= max) {
      const oldest = heard.keys().next();
      if (oldest.done === true) break;
      heard.delete(oldest.value);
    }
  };
  const remember = (key: string): void => {
    heard.delete(key); // re-insert: newest last
    prune();
    heard.set(key, now() + ttl);
  };

  const unsubscribe = options.listen.subscribe(CALL_CANCEL_CHANNEL, {
    notification(payload) {
      if (payload.length > 1024) return;
      try {
        const parsed: unknown = JSON.parse(payload);
        if (
          Array.isArray(parsed) &&
          parsed.every((v) => typeof v === "string" || typeof v === "number")
        ) {
          remember(JSON.stringify(parsed));
        }
      } catch {
        // A malformed hint is ignored.
      }
    },
  });

  return {
    async cancel(sandboxId, connectorId, call) {
      const key = keyOf(sandboxId, connectorId, call);
      remember(key);
      try {
        await options.send(CALL_CANCEL_CHANNEL, key);
      } catch (err) {
        options.log?.warn({ err }, "mcp: call cancel could not be sent to other replicas");
      }
    },
    take(sandboxId, connectorId, call) {
      const key = keyOf(sandboxId, connectorId, call);
      const expires = heard.get(key);
      if (expires === undefined) return false;
      heard.delete(key);
      return expires > now();
    },
    close: unsubscribe,
  };
}
