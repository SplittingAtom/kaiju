/** Tool policy rules as `/v1/site/policy` and `/v1/team/policy` return them (KOBE-35). */

import type { RuleCovers } from "@kaiju/protocol";

export type RuleEffect = "deny" | "ask" | "allow";

/** A stored rule (the server sends snake_case; it arrives camelized, `argPattern` kept verbatim). */
export interface PolicyRule {
  readonly id: string;
  readonly scope: "site" | "team" | "user";
  readonly effect: RuleEffect;
  readonly toolGlob: string;
  /** JSON pointer → glob over the tool input; keys are pointers, never camelized. */
  readonly argPattern: Readonly<Record<string, string>> | null;
  readonly note: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  /** An allow rule for `save_shared_files` (KOBE-1212): what it covers, by its name now. */
  readonly covers?: RuleCovers;
}

export interface NewRule {
  readonly effect: RuleEffect;
  readonly toolGlob: string;
  readonly note: string | null;
  readonly expiresAt: string | null;
  /** Only an allow rule for `save_shared_files` has one here (KOBE-1212). */
  readonly argPattern?: Readonly<Record<string, string>> | undefined;
}

/** The rule body in the routes' wire casing (snake_case, strict schema). */
export function ruleBody(rule: NewRule) {
  return {
    effect: rule.effect,
    tool_glob: rule.toolGlob,
    note: rule.note,
    expires_at: rule.expiresAt,
    ...(rule.argPattern === undefined ? {} : { arg_pattern: rule.argPattern }),
  };
}
