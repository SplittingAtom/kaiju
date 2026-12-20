import { createHash } from "node:crypto";
import { canonicalJson } from "@kaiju/protocol";
import { z } from "zod";

/**
 * MCP prompts as slash commands (KOBE-988, MCP-6; D27 amended by Chris 2026-12-19): what Kaiju
 * pins of a connector's `prompts/list` entries in `connector_prompts`. The proxy bounds the
 * listing; the server checks every entry again here and hashes its definition itself (name,
 * title, description, arguments). The text a prompt expands to is not pinnable (it depends on the
 * arguments): it is fetched server-side when a member uses the prompt, capped, text only, and only
 * ever becomes that member's own message.
 */

/** Most prompts Kaiju keeps per connector; a longer listing is cut (and nothing marked gone). */
export const CONNECTOR_PROMPTS_MAX = 200;
export const CONNECTOR_PROMPT_NAME_MAX = 128;
export const CONNECTOR_PROMPT_TITLE_MAX = 256;
export const CONNECTOR_PROMPT_DESCRIPTION_MAX = 2048;
/** Most arguments per prompt, and the caps on each. */
export const CONNECTOR_PROMPT_ARGS_MAX = 32;
export const CONNECTOR_PROMPT_ARG_NAME_MAX = 64;
/** Largest value a member may send for one argument. */
export const CONNECTOR_PROMPT_ARG_VALUE_MAX = 4096;
/** Largest expanded prompt text Kaiju puts into a member's composer (UTF-8 bytes). */
export const CONNECTOR_PROMPT_TEXT_MAX_BYTES = 64 * 1024;

/** A prompt name as Kaiju keeps it: printable, no spaces (it becomes part of a slash word). */
export const CONNECTOR_PROMPT_NAME_PATTERN = /^[\x21-\x7e]{1,128}$/;
/** An argument name: letters, digits, `_`, `-` and `.`. */
export const CONNECTOR_PROMPT_ARG_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * A connector prompt's state: `proposed` listed, never approved (offered nowhere); `approved` a
 * Site admin approved this definition; `drifted` approved, but the live definition differs
 * (`proposed` holds it; offered nowhere until approved again, like a drifted tool); `rejected` a
 * Site admin rejected this definition (a changed one is proposed again).
 */
export const CONNECTOR_PROMPT_STATES = ["proposed", "approved", "drifted", "rejected"] as const;
export type ConnectorPromptState = (typeof CONNECTOR_PROMPT_STATES)[number];

export const connectorPromptArgumentSchema = z.strictObject({
  name: z.string().regex(CONNECTOR_PROMPT_ARG_NAME_PATTERN),
  title: z.string().min(1).max(CONNECTOR_PROMPT_TITLE_MAX).optional(),
  description: z.string().min(1).max(CONNECTOR_PROMPT_DESCRIPTION_MAX).optional(),
  required: z.boolean(),
});
export type ConnectorPromptArgument = z.infer<typeof connectorPromptArgumentSchema>;

/** The definition Kaiju pins (and hashes): what the Site admin reviews. */
export const connectorPromptDefinitionSchema = z.strictObject({
  name: z.string().regex(CONNECTOR_PROMPT_NAME_PATTERN),
  title: z.string().min(1).max(CONNECTOR_PROMPT_TITLE_MAX).optional(),
  description: z.string().min(1).max(CONNECTOR_PROMPT_DESCRIPTION_MAX).optional(),
  arguments: z
    .array(connectorPromptArgumentSchema)
    .max(CONNECTOR_PROMPT_ARGS_MAX)
    .refine((args) => new Set(args.map((a) => a.name)).size === args.length, "duplicate argument"),
});
export type ConnectorPromptDefinition = z.infer<typeof connectorPromptDefinitionSchema>;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/** On a drifted row: the live definition and its hash, awaiting review. */
export const proposedConnectorPromptSchema = z.strictObject({
  definition: connectorPromptDefinitionSchema,
  hash: hex64,
});
export type ProposedConnectorPrompt = z.infer<typeof proposedConnectorPromptSchema>;

/** SHA-256 (hex) of the definition's canonical JSON. */
export function connectorPromptHash(definition: ConnectorPromptDefinition): string {
  return createHash("sha256").update(canonicalJson(definition), "utf8").digest("hex");
}

const optionalText = (value: unknown, max: number): string | undefined | null => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > max) return null;
  return value;
};

/**
 * One listed entry as Kaiju pins it, or null when it cannot be pinned (malformed, over a cap).
 * Unknown keys (icons, `_meta`) are dropped: only what the definition hash covers is kept.
 */
export function checkConnectorPrompt(raw: unknown): ConnectorPromptDefinition | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.name !== "string" || !CONNECTOR_PROMPT_NAME_PATTERN.test(entry.name)) {
    return null;
  }
  const title = optionalText(entry.title, CONNECTOR_PROMPT_TITLE_MAX);
  const description = optionalText(entry.description, CONNECTOR_PROMPT_DESCRIPTION_MAX);
  if (title === null || description === null) return null;
  const rawArgs = entry.arguments ?? [];
  if (!Array.isArray(rawArgs) || rawArgs.length > CONNECTOR_PROMPT_ARGS_MAX) return null;
  const args: ConnectorPromptArgument[] = [];
  for (const a of rawArgs) {
    if (typeof a !== "object" || a === null || Array.isArray(a)) return null;
    const arg = a as Record<string, unknown>;
    if (typeof arg.name !== "string" || !CONNECTOR_PROMPT_ARG_NAME_PATTERN.test(arg.name)) {
      return null;
    }
    const argTitle = optionalText(arg.title, CONNECTOR_PROMPT_TITLE_MAX);
    const argDescription = optionalText(arg.description, CONNECTOR_PROMPT_DESCRIPTION_MAX);
    if (argTitle === null || argDescription === null) return null;
    args.push({
      name: arg.name,
      ...(argTitle === undefined ? {} : { title: argTitle }),
      ...(argDescription === undefined ? {} : { description: argDescription }),
      required: arg.required === true,
    });
  }
  const definition = {
    name: entry.name,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    arguments: args,
  };
  return connectorPromptDefinitionSchema.safeParse(definition).success ? definition : null;
}

/** A stored definition (or proposal), or undefined when it does not parse. */
export function parseConnectorPromptDefinition(
  value: unknown,
): ConnectorPromptDefinition | undefined {
  const parsed = connectorPromptDefinitionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function parseProposedConnectorPrompt(value: unknown): ProposedConnectorPrompt | undefined {
  const parsed = proposedConnectorPromptSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The arguments a member sends for `definition`, checked: only declared names, strings within
 * the cap, every required one present and non-empty. Undefined when they do not fit.
 */
export function checkPromptArguments(
  definition: ConnectorPromptDefinition,
  values: Readonly<Record<string, unknown>>,
): Record<string, string> | undefined {
  const declared = new Map(definition.arguments.map((a) => [a.name, a]));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!declared.has(key) || typeof value !== "string") return undefined;
    if (value.length > CONNECTOR_PROMPT_ARG_VALUE_MAX) return undefined;
    if (value !== "") out[key] = value;
  }
  for (const arg of definition.arguments) {
    if (arg.required && out[arg.name] === undefined) return undefined;
  }
  return out;
}
