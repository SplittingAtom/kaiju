import { z } from "zod";
import {
  askCreateCallShape,
  askFailFields,
  askPollShape,
  askResultFields,
  askWaitingFields,
} from "../ask-user.js";
import { idSchema, uuidSchema } from "../common.js";
import { SANDBOX_WIRE_VERSION } from "./connection.js";

/**
 * `ask_user` frames (KOBE-1167, ask-user.ts), behind hello capability `ask_user`. Joined to the
 * frame unions (frames.ts) by the server's ticket (AU-B), together with their gated specs: a tool
 * frame in the union does not compile on the server without one.
 */
function frame<T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
  return z.strictObject({ v: z.literal(SANDBOX_WIRE_VERSION), type: z.literal(type), ...shape });
}

/**
 * Sandbox -> server: the `ask_user` call kaiju-policy let through. Idempotent on run and tool call
 * (a re-sent create returns the same question). Answered by `ask.create_result`.
 */
export const askCreateFrameSchema = frame("ask.create", {
  request_id: idSchema,
  run_id: uuidSchema,
  thread_id: uuidSchema,
  tool_call_id: idSchema,
  ...askCreateCallShape,
});

/**
 * Sandbox -> server: wait for the answer of the call's question. The server holds it up to
 * `ASK_POLL_HOLD_MS` (answering early on the bus hint `ask:<id>`), then answers `ask.poll_result`.
 */
export const askPollFrameSchema = frame("ask.poll", {
  request_id: idSchema,
  run_id: uuidSchema,
  thread_id: uuidSchema,
  tool_call_id: idSchema,
  ...askPollShape,
});

/** Server -> sandbox; `error.code` is open (known: `ASK_ERROR_CODES`). */
export const askCreateResultFrameSchema = z.union([
  frame("ask.create_result", { request_id: idSchema, ...askWaitingFields }),
  frame("ask.create_result", { request_id: idSchema, ...askResultFields }),
  frame("ask.create_result", { request_id: idSchema, ...askFailFields }),
]);
export const askPollResultFrameSchema = z.union([
  frame("ask.poll_result", { request_id: idSchema, ...askWaitingFields }),
  frame("ask.poll_result", { request_id: idSchema, ...askResultFields }),
  frame("ask.poll_result", { request_id: idSchema, ...askFailFields }),
]);

export type AskCreateFrame = z.infer<typeof askCreateFrameSchema>;
export type AskPollFrame = z.infer<typeof askPollFrameSchema>;
export type AskCreateResultFrame = z.infer<typeof askCreateResultFrameSchema>;
export type AskPollResultFrame = z.infer<typeof askPollResultFrameSchema>;
