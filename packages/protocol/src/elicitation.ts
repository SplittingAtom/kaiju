import { z } from "zod";
import { idSchema, timestampSchema, uuidSchema } from "./common.js";

/**
 * Connector input requests (KOBE-986, MCP-4; decisions EL-1..EL-5, D-5 of KOBE-990). A connector's
 * server asks the member for input during a tool call with the MCP 2026-07-28 multi round-trip
 * request: its `tools/call` answers `input_required` with an `elicitation/create` request, mcp-proxy
 * hands it to the server, the conversation shows a card, and the proxy retries the call with the
 * member's answer. The request and the answer never reach the sandbox; the audit log records that a
 * request was answered (how, by whom or by which rule), never the answer.
 *
 * The server turns the connector's restricted JSON Schema into {@link ElicitationField}s (one flat
 * object of primitive properties, as MCP allows); anything else is refused before a card is shown.
 */

/** Site setting bounds (EL-4, Site console > System settings): minutes a card waits. */
export const ELICITATION_TIMEOUT_DEFAULT_MINUTES = 10;
export const ELICITATION_TIMEOUT_MIN_MINUTES = 1;
export const ELICITATION_TIMEOUT_MAX_MINUTES = 30;

/**
 * Pi's per-request MCP timeout for connector servers (seconds, `mcp.json` `timeout`): a call that
 * waits for the member must outlast the longest card plus the connector's own rounds. mcp-proxy
 * bounds every call itself (55 s per upstream round), so this only matters while a card waits.
 */
export const MCP_CALL_TIMEOUT_SECONDS = 33 * 60;

/** Longest message shown on a card, and the most fields and options one form may have. */
export const ELICITATION_MESSAGE_MAX = 2000;
export const ELICITATION_FIELDS_MAX = 20;
export const ELICITATION_OPTIONS_MAX = 100;
export const ELICITATION_TEXT_MAX = 10_000;
export const ELICITATION_URL_MAX = 2048;

export const ELICITATION_FIELD_KINDS = [
  "text",
  "number",
  "integer",
  "boolean",
  "select",
  "multiselect",
] as const;
export type ElicitationFieldKind = (typeof ELICITATION_FIELD_KINDS)[number];

export const ELICITATION_TEXT_FORMATS = ["email", "uri", "date", "date-time"] as const;

const fieldName = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const shortText = z.string().max(200);
const elicitationValueSchema = z.union([
  z.string().max(ELICITATION_TEXT_MAX),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(200)).max(ELICITATION_OPTIONS_MAX),
]);
export type ElicitationValue = z.infer<typeof elicitationValueSchema>;

/** One form field, as the card renders it (normalised by the server from the connector's schema). */
export const elicitationFieldSchema = z.strictObject({
  name: fieldName,
  kind: z.enum(ELICITATION_FIELD_KINDS),
  title: shortText.optional(),
  description: z.string().max(1000).optional(),
  required: z.boolean(),
  /** `text`: an input type hint (never a password: secret fields are refused, EL-3). */
  format: z.enum(ELICITATION_TEXT_FORMATS).optional(),
  min_length: z.number().int().nonnegative().max(ELICITATION_TEXT_MAX).optional(),
  max_length: z.number().int().positive().max(ELICITATION_TEXT_MAX).optional(),
  minimum: z.number().finite().optional(),
  maximum: z.number().finite().optional(),
  min_items: z.number().int().nonnegative().max(ELICITATION_OPTIONS_MAX).optional(),
  max_items: z.number().int().positive().max(ELICITATION_OPTIONS_MAX).optional(),
  /** `select` / `multiselect`: the choices, value and label. */
  options: z
    .array(z.strictObject({ value: shortText, label: shortText }))
    .max(ELICITATION_OPTIONS_MAX)
    .optional(),
  default: elicitationValueSchema.optional(),
});
export type ElicitationField = z.infer<typeof elicitationFieldSchema>;

export const elicitationFieldsSchema = z.array(elicitationFieldSchema).max(ELICITATION_FIELDS_MAX);

export const ELICITATION_ACTIONS = ["accept", "decline", "cancel"] as const;
export const elicitationActionSchema = z.enum(ELICITATION_ACTIONS);
export type ElicitationAction = z.infer<typeof elicitationActionSchema>;

/** The member's answer: `content` only with `accept`, keyed by field name. */
export const elicitationContentSchema = z.record(fieldName, elicitationValueSchema);
export type ElicitationContent = z.infer<typeof elicitationContentSchema>;

/** `POST /v1/elicitations/{id}` (the run's member only). */
export const elicitationAnswerSchema = z
  .strictObject({
    action: elicitationActionSchema,
    content: elicitationContentSchema.optional(),
  })
  .refine((a) => a.action === "accept" || a.content === undefined, {
    message: "Only an accepted request carries content.",
  });
export type ElicitationAnswer = z.infer<typeof elicitationAnswerSchema>;

/**
 * Who or what answered: the member, the card's timeout (declined, EL-4), the run ending
 * (cancelled), Kaiju itself (a request it refuses, or an unattended run: declined, EL-1/EL-3/EL-5)
 * or the member's remembered approval / a team allow rule (a confirm-only request in an
 * unattended run, accepted, EL-1b).
 */
export const ELICITATION_ANSWERED_BY = ["member", "timeout", "run_ended", "kaiju", "rule"] as const;
export const elicitationAnsweredBySchema = z.enum(ELICITATION_ANSWERED_BY);
export type ElicitationAnsweredBy = z.infer<typeof elicitationAnsweredBySchema>;

/** Why Kaiju (or a rule) answered without the member. */
export const ELICITATION_REASONS = [
  /** EL-3: a field looks like a password, token, API key or other secret. */
  "secret_fields",
  /** EL-5: not https, or not on the connector's own domain or an origin the site admin allows. */
  "url_not_allowed",
  /** Not an elicitation, or a form Kaiju cannot show (nested objects, too many fields). */
  "unsupported_request",
  /** EL-1: a scheduled, auto-mode or skill eval run: nobody is there to answer. */
  "unattended",
  /** EL-1b: confirm-only, and the member's remembered approval allowed the tool. */
  "remembered_approval",
  /** EL-1b: confirm-only, and a team allow rule allowed the tool. */
  "allow_rule",
  /** The call's tool card could not be found in the conversation, so nobody could be asked. */
  "not_shown",
] as const;
export const elicitationReasonSchema = z.enum(ELICITATION_REASONS);
export type ElicitationReason = z.infer<typeof elicitationReasonSchema>;

export const ELICITATION_MODES = ["form", "url"] as const;
export const elicitationModeSchema = z.enum(ELICITATION_MODES);
export type ElicitationMode = z.infer<typeof elicitationModeSchema>;

/** `elicitation.requested`: the card (server-written only). */
export const elicitationRequestedPayloadSchema = z.strictObject({
  elicitation_id: uuidSchema,
  tool_call_id: idSchema,
  /** Pi's name of the tool (`mcp__<server>__<tool>`). */
  tool: z.string().min(1).max(256),
  /** The connector's name. */
  connector: z.string().min(1).max(200),
  mode: elicitationModeSchema,
  /** The connector's own text, shown as its words (plain text, never rendered as markup). */
  message: z.string().max(ELICITATION_MESSAGE_MAX),
  /** Form mode: the fields; none = a confirm-only request (Accept / Decline). */
  fields: elicitationFieldsSchema.optional(),
  /** URL mode (EL-5): the https page to open in a new tab, and its full host name. */
  url: z.string().max(ELICITATION_URL_MAX).optional(),
  url_domain: z.string().min(1).max(253).optional(),
  expires_at: timestampSchema,
});
export type ElicitationRequestedPayload = z.infer<typeof elicitationRequestedPayloadSchema>;

/** `elicitation.resolved`: how a request was answered (also a refusal no card was shown for). */
export const elicitationResolvedPayloadSchema = z.strictObject({
  elicitation_id: uuidSchema,
  tool_call_id: idSchema,
  tool: z.string().min(1).max(256),
  connector: z.string().min(1).max(200),
  action: elicitationActionSchema,
  by: elicitationAnsweredBySchema,
  reason: elicitationReasonSchema.optional(),
  /** The member who answered (`by: "member"`). */
  decided_by: uuidSchema.optional(),
});
export type ElicitationResolvedPayload = z.infer<typeof elicitationResolvedPayloadSchema>;

/** A pending or answered request, as `POST /v1/elicitations/{id}` returns it. */
export const elicitationViewSchema = z.strictObject({
  elicitation_id: uuidSchema,
  status: z.enum(["pending", "accepted", "declined", "cancelled"]),
  by: elicitationAnsweredBySchema.optional(),
  expires_at: timestampSchema,
});
export type ElicitationView = z.infer<typeof elicitationViewSchema>;
