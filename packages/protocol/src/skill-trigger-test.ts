import { z } from "zod";

/**
 * The skill builder's trigger test (KOBE-964, spec docs/specs/skill-builder.md SB-13, §6.5): the
 * description decides when a skill is used, so the builder asks the member's model which prompts
 * the draft's description would fire. The prompts are the member's (each marked should trigger or
 * near miss) or, without any, written by a first call; a second call that never sees the marks
 * judges each prompt. Both are `skill_trigger_test` server calls on the member's own budget.
 *
 * What runs is what was estimated (the eval pattern, KOBE-962): `GET …/trigger-test/estimate`
 * answers the draft revision and the number of calls; `POST …/trigger-test` sends them back as
 * `estimated` and is refused with 409 `estimate_stale` (and the new estimate) when the draft or
 * the prompt count moved on.
 */

export const TRIGGER_TEST_MAX_PROMPTS = 12;
export const TRIGGER_TEST_PROMPT_MAX_CHARS = 500;
/** How many of each kind a generating call writes. */
export const TRIGGER_TEST_GENERATED_EACH = 4;
export const TRIGGER_TEST_REASON_MAX_CHARS = 200;

// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u;

export const triggerTestPromptSchema = z.strictObject({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(TRIGGER_TEST_PROMPT_MAX_CHARS)
    .regex(NO_CONTROL, { error: "No control characters." }),
  /** The member's mark: true should load the skill, false is a near miss. */
  shouldTrigger: z.boolean(),
});
export type TriggerTestPrompt = z.infer<typeof triggerTestPromptSchema>;

/** The estimate the member saw (sent back with Run). */
export const triggerTestEstimatedSchema = z.strictObject({
  rev: z.number().int().min(1),
  /** 1 (the member's prompts) or 2 (write prompts, then judge them). */
  calls: z.number().int().min(1).max(2),
  /** The prompts it was for; 0: Kaiju writes them. */
  prompts: z.number().int().min(0).max(TRIGGER_TEST_MAX_PROMPTS),
});
export type TriggerTestEstimated = z.infer<typeof triggerTestEstimatedSchema>;

export const triggerTestRequestSchema = z.strictObject({
  /** The member's prompts; left out: Kaiju writes should-trigger and near-miss prompts first. */
  prompts: z.array(triggerTestPromptSchema).min(1).max(TRIGGER_TEST_MAX_PROMPTS).optional(),
  estimated: triggerTestEstimatedSchema,
});
export type TriggerTestRequest = z.infer<typeof triggerTestRequestSchema>;

/** `GET …/trigger-test/estimate?prompts=<n>`. */
export interface TriggerTestEstimate {
  readonly rev: number;
  readonly calls: number;
  readonly prompts: number;
  /** The team default model the test runs on (alias). */
  readonly model: string;
  /** Dollars at the model's catalog prices; null when it has none. */
  readonly costUsd: number | null;
}

export interface TriggerTestResult {
  readonly prompt: string;
  readonly shouldTrigger: boolean;
  /** Whether the model would load the skill for this prompt. */
  readonly triggers: boolean;
  readonly reason: string;
}

/** `POST …/trigger-test` (200). */
export interface TriggerTestOutcome {
  readonly rev: number;
  readonly model: string;
  /** Kaiju wrote the prompts (none were sent). */
  readonly generated: boolean;
  readonly results: readonly TriggerTestResult[];
}
