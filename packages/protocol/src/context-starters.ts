import { z } from "zod";
import { NO_CONTROL_CHARS, toolInputSchema, uuidSchema } from "./common.js";
import { MENTION_ENCODED_MAX } from "./mentions.js";

/**
 * Context-aware starters (KOBE-968; server KOBE-1001, spec docs/specs/smart-starters.md section
 * 7). CONTRACT: while a member's new, empty conversation has files or database objects in its
 * composer, the chips under the composer are starters that fit those artifacts. They replace the
 * nightly Smart Starters and the agent's own starters while anything is attached (CS-5).
 *
 * Route (server): `POST /v1/context-starters` with {@link ContextStartersRequest} →
 * {@link ContextStartersResponse}. The web asks twice per attachment set:
 *
 * - `stage: "template"` at once: chips from names, kinds and file types only. No sample is read,
 *   no model is called, no budget or rate token is spent.
 * - `stage: "model"` after {@link CONTEXT_STARTERS_DEBOUNCE_MS} without changes: the server reads
 *   a small sample with the member's own access and asks the Workspace's default model, billed to
 *   the member (`run_usage.kind = context_starters`). A model failure, a cap, a budget refusal or
 *   an empty reply is **not** an error: the reply is the template chips with `source: "template"`
 *   (CSD-2). A cache hit (same member, agent, model and artifact versions, 24 h) is `source:
 *   "cache"` and costs nothing.
 *
 * Errors: 400 `invalid_request`; 403 `disabled` (the Site setting, the Workspace switch, or the
 * member hid the chips); 404 `unknown_artifact` (not the member's, gone, or a connector they
 * cannot use: one answer for all); 429 `rate_limited` (model stage only, 20 a minute per member,
 * or a model call of theirs still running).
 *
 * A chip fills the composer with `prompt`; it never sends by itself.
 *
 * Settings: `GET/PUT /v1/team/context-starters` (the Workspace switch, on unless turned off;
 * Workspace admins change it) → {@link ContextStartersWorkspace}; `GET/PUT
 * /v1/team/context-starters/hide` (the member's own hide) → {@link ContextStarterMember}, whose
 * `active` tells the web whether to ask at all.
 */

/** At most this many context chips (CS-5). */
export const CONTEXT_STARTERS_MAX = 4;
/** Longest chip text and composer text, in characters (as the nightly starters). */
export const CONTEXT_STARTER_LABEL_MAX = 80;
export const CONTEXT_STARTER_PROMPT_MAX = 500;
/** At most this many artifacts per request, in the order the member added them. */
export const CONTEXT_STARTER_ARTIFACTS_MAX = 20;
/** The model sees this many artifacts with a sample; the rest by metadata only (CS-6). */
export const CONTEXT_STARTER_SAMPLED_MAX = 5;
/** A connector object's reference, in characters. */
export const CONTEXT_STARTER_OBJECT_REF_MAX = 512;
/** A connector object's display name, in characters. */
export const CONTEXT_STARTER_OBJECT_NAME_MAX = 200;
/** A name as shown in a chip, in characters (longer ones are clipped with an ellipsis). */
export const CONTEXT_STARTER_NAME_SHOWN_MAX = 40;
/** The web waits this long after the last attachment change before the model stage (CSD-1). */
export const CONTEXT_STARTERS_DEBOUNCE_MS = 600;
/** Model-stage calls that miss the cache, per member and Workspace (CSD-1). */
export const CONTEXT_STARTERS_RATE = { windowMs: 60_000, max: 20 } as const;
/** A cached answer lasts this long (CS-8). */
export const CONTEXT_STARTERS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** An MCP tool's upstream name (as pinned snapshots allow). */
const toolNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);

/**
 * One call the connector's picker declared for an object it listed (its `composer.attachObject`
 * hook): a tool of the same connector and its arguments. The server checks it like an MCP App's
 * own call and runs it only when the tool is pinned, read-only, offered to apps, in the
 * Workspace's exposure and allowed by policy; anything else gives template chips.
 */
export const contextStarterToolCallSchema = z.strictObject({
  tool: toolNameSchema,
  arguments: toolInputSchema,
});
export type ContextStarterToolCall = z.infer<typeof contextStarterToolCallSchema>;

export const CONTEXT_STARTER_OBJECT_KINDS = ["table", "view", "item"] as const;

const shortText = (max: number) => z.string().min(1).max(max).regex(NO_CONTROL_CHARS);

export const contextStarterArtifactSchema = z.discriminatedUnion("kind", [
  /** A file attached from the computer (`POST /v1/uploads`), the member's own. */
  z.strictObject({ kind: z.literal("upload"), fileId: uuidSchema }),
  /** An `@file` mention: a path of the member's own synced workspace (mention rules apply). */
  z.strictObject({
    kind: z.literal("workspace_file"),
    path: z.string().min(1).max(MENTION_ENCODED_MAX),
  }),
  /** A connector object attached through its picker. */
  z.strictObject({
    kind: z.literal("object"),
    connectorId: uuidSchema,
    objectKind: z.enum(CONTEXT_STARTER_OBJECT_KINDS),
    ref: shortText(CONTEXT_STARTER_OBJECT_REF_MAX),
    /** What the chip calls it (default: the last segment of `ref`). */
    name: shortText(CONTEXT_STARTER_OBJECT_NAME_MAX).optional(),
    /** The picker's describe call (columns and types); model stage only. */
    describe: contextStarterToolCallSchema.optional(),
    /** The picker's sample call (the first rows); model stage only. */
    sample: contextStarterToolCallSchema.optional(),
  }),
]);
export type ContextStarterArtifact = z.infer<typeof contextStarterArtifactSchema>;

export const CONTEXT_STARTER_STAGES = ["template", "model"] as const;
export type ContextStarterStage = (typeof CONTEXT_STARTER_STAGES)[number];

export const contextStartersRequestSchema = z.strictObject({
  /** The agent chosen for the new conversation; null: the one a new conversation starts with. */
  agentId: uuidSchema.nullable(),
  artifacts: z.array(contextStarterArtifactSchema).min(1).max(CONTEXT_STARTER_ARTIFACTS_MAX),
  stage: z.enum(CONTEXT_STARTER_STAGES),
});
export type ContextStartersRequest = z.infer<typeof contextStartersRequestSchema>;

export const contextStarterChipSchema = z.strictObject({
  /** The chip's text (plain text, never markup). */
  label: z.string().min(1).max(CONTEXT_STARTER_LABEL_MAX),
  /** What the chip puts in the composer. */
  prompt: z.string().min(1).max(CONTEXT_STARTER_PROMPT_MAX),
});
export type ContextStarterChip = z.infer<typeof contextStarterChipSchema>;

export const CONTEXT_STARTER_SOURCES = ["template", "model", "cache"] as const;
export type ContextStarterSource = (typeof CONTEXT_STARTER_SOURCES)[number];

export const contextStartersResponseSchema = z.strictObject({
  chips: z.array(contextStarterChipSchema).max(CONTEXT_STARTERS_MAX),
  source: z.enum(CONTEXT_STARTER_SOURCES),
});
export type ContextStartersResponse = z.infer<typeof contextStartersResponseSchema>;

/** `PUT /v1/team/context-starters`. */
export const contextStartersWorkspaceBodySchema = z.strictObject({ enabled: z.boolean() });
/** `GET/PUT /v1/team/context-starters`: the Workspace switch (on unless turned off, CS-4). */
export const contextStartersWorkspaceSchema = z.strictObject({
  enabled: z.boolean(),
  site_allowed: z.boolean(),
  /** Both on: members get context chips (unless they hid them). */
  active: z.boolean(),
});
export type ContextStartersWorkspace = z.infer<typeof contextStartersWorkspaceSchema>;

/** `PUT /v1/team/context-starters/hide`. */
export const contextStarterHideBodySchema = z.strictObject({ hidden: z.boolean() });
/** `GET/PUT /v1/team/context-starters/hide`: the member's own hide and whether to ask at all. */
export const contextStarterMemberSchema = z.strictObject({
  hidden: z.boolean(),
  /** The Site allows the feature and the Workspace has it on (the member's hide aside). */
  active: z.boolean(),
});
export type ContextStarterMember = z.infer<typeof contextStarterMemberSchema>;

/** The model's reply (the server screens every chip again). */
export const contextStartersReplySchema = z.object({
  chips: z
    .array(z.object({ label: z.string(), prompt: z.string() }))
    .min(1)
    .max(CONTEXT_STARTERS_MAX),
});

/** The same reply as a JSON schema, for providers that take structured output. */
export const CONTEXT_STARTERS_REPLY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["chips"],
  properties: {
    chips: {
      type: "array",
      minItems: 1,
      maxItems: CONTEXT_STARTERS_MAX,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "prompt"],
        properties: {
          label: { type: "string", maxLength: CONTEXT_STARTER_LABEL_MAX },
          prompt: { type: "string", maxLength: CONTEXT_STARTER_PROMPT_MAX },
        },
      },
    },
  },
} as const;
