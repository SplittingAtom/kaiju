import { randomBytes } from "node:crypto";
import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import {
  SERVER_CALL_LIMITS,
  TRIGGER_TEST_GENERATED_EACH,
  type TriggerTestEstimate,
  type TriggerTestOutcome,
  type TriggerTestPrompt,
} from "@kaiju/protocol";
import type { Logger } from "pino";
import { ServerCallError, type ServerCallClient } from "../../models/gateway-client.js";
import { resolveManifestModel, type ModelTarget } from "../manifest/generate.js";
import {
  JUDGE_SYSTEM_PROMPT,
  WRITE_SYSTEM_PROMPT,
  judgeMessages,
  judgedPrompts,
  writeMessages,
  writtenPrompts,
  type SkillText,
} from "./prompt.js";

/**
 * The skill builder's trigger test (KOBE-964, spec skill-builder SB-13): `skill_trigger_test`
 * server calls (run-less, KOBE-564's pattern) on the team's default model, never a fallback, under
 * the member's own budget lines (the gateway reserves them like any call). Without the member's
 * prompts a first call writes should-trigger and near-miss prompts; a second call, which never
 * sees which is which, judges each one. One test at a time per member on this replica.
 */

/** Assumed length of a member's prompt when only the count is known (the estimate). */
const ASSUMED_PROMPT_CHARS = 100;
/** Assumed output: a written prompt, and one verdict with its reason. */
const WRITE_TOKENS_PER_PROMPT = 40;
const JUDGE_TOKENS_PER_PROMPT = 40;
const JUDGE_BASE_TOKENS = 20;

export type TriggerTestFailure =
  "busy" | "no_model" | "model_not_enabled" | "too_large" | "call_failed" | "unreadable_reply";

export type TriggerTestRun =
  | { readonly ok: true; readonly outcome: Omit<TriggerTestOutcome, "rev"> }
  | { readonly ok: false; readonly code: TriggerTestFailure; readonly message: string };

export type TriggerTestEstimateResult =
  | { readonly ok: true; readonly estimate: Omit<TriggerTestEstimate, "rev"> }
  | {
      readonly ok: false;
      readonly code: "no_model" | "model_not_enabled";
      readonly message: string;
    };

export interface TriggerTester {
  estimate(teamId: string, skill: SkillText, prompts: number): Promise<TriggerTestEstimateResult>;
  run(input: {
    readonly teamId: string;
    readonly userId: string;
    readonly skill: SkillText;
    readonly prompts?: readonly TriggerTestPrompt[] | undefined;
  }): Promise<TriggerTestRun>;
}

export interface TriggerTesterOptions {
  readonly db: KaijuDb;
  readonly client: ServerCallClient;
  readonly log: Pick<Logger, "warn">;
  /** Seam for tests (default: the team's default model, `resolveManifestModel`). */
  readonly resolveModel?: (teamId: string) => Promise<ModelTarget>;
}

const tokens = (chars: number) => Math.ceil(chars / 4);
const roundUsd = (x: number) => Math.round(x * 1_000_000) / 1_000_000;

/** The calls a test makes: with the member's `prompts` (n > 0) one, else two. */
export const callsFor = (prompts: number) => (prompts > 0 ? 1 : 2);

function noModel(code: "no_model" | "model_not_enabled") {
  return {
    ok: false as const,
    code,
    message:
      code === "no_model"
        ? "The team has no enabled model to run the trigger test with."
        : "The team's default model is not enabled.",
  };
}

export function createTriggerTester(options: TriggerTesterOptions): TriggerTester {
  const { db, client, log } = options;
  const resolveModel =
    options.resolveModel ?? ((teamId: string) => resolveManifestModel(db, teamId, undefined));
  const inFlight = new Set<string>();

  async function pricesOf(teamId: string, alias: string) {
    return withTeam(db, teamId, async (tx) => {
      const res = await tx.execute<{ input: unknown; output: unknown }>(sql`
        SELECT input_usd_per_mtok AS input, output_usd_per_mtok AS output
          FROM model_catalog WHERE alias = ${alias}`);
      const r = res.rows[0];
      if (!r || r.input === null || r.output === null) return null;
      return { input: Number(r.input), output: Number(r.output) };
    });
  }

  async function call(
    teamId: string,
    userId: string,
    target: Extract<ModelTarget, { ok: true }>,
    messages: NonNullable<ReturnType<typeof writeMessages>>,
  ): Promise<string | TriggerTestRun> {
    try {
      return await client.complete({
        purpose: "skill_trigger_test",
        teamId,
        userId,
        model: target.gatewayModel,
        reasoning: target.reasoning,
        messages,
        signal: AbortSignal.timeout(SERVER_CALL_LIMITS.skill_trigger_test.timeout_ms),
      });
    } catch (err) {
      const code = err instanceof ServerCallError ? err.code : "error";
      log.warn(
        { purpose: "skill_trigger_test", team_id: teamId, model: target.alias, code },
        "trigger test call failed",
      );
      return {
        ok: false,
        code: "call_failed",
        message: `The model ${target.alias} did not answer (${code.replaceAll("_", " ")}).`,
      };
    }
  }

  async function runOnce(input: Parameters<TriggerTester["run"]>[0]): Promise<TriggerTestRun> {
    const target = await resolveModel(input.teamId);
    if (!target.ok) return noModel(target.code);
    const nonce = () => randomBytes(16).toString("hex");
    let prompts = input.prompts;
    if (prompts === undefined) {
      const messages = writeMessages(input.skill, nonce());
      if (!messages)
        return { ok: false, code: "too_large", message: "The description is too long to test." };
      const reply = await call(input.teamId, input.userId, target, messages);
      if (typeof reply !== "string") return reply;
      const written = writtenPrompts(reply);
      if (!written)
        return {
          ok: false,
          code: "unreadable_reply",
          message: `The model ${target.alias} wrote no usable prompts. Try again, or write your own.`,
        };
      prompts = written;
    }
    const messages = judgeMessages(
      input.skill,
      prompts.map((p) => p.prompt),
      nonce(),
    );
    if (!messages)
      return { ok: false, code: "too_large", message: "The prompts are too long to test." };
    const reply = await call(input.teamId, input.userId, target, messages);
    if (typeof reply !== "string") return reply;
    const verdicts = judgedPrompts(reply, prompts.length);
    if (!verdicts)
      return {
        ok: false,
        code: "unreadable_reply",
        message: `The model ${target.alias} did not judge every prompt. Try again.`,
      };
    return {
      ok: true,
      outcome: {
        model: target.alias,
        generated: input.prompts === undefined,
        results: verdicts.map((v, i) => ({
          prompt: prompts[i]?.prompt ?? "",
          shouldTrigger: prompts[i]?.shouldTrigger ?? false,
          triggers: v.triggers,
          reason: v.reason,
        })),
      },
    };
  }

  return {
    async estimate(teamId, skill, prompts) {
      const target = await resolveModel(teamId);
      if (!target.ok) return noModel(target.code);
      const prices = await pricesOf(teamId, target.alias);
      const generate = prompts === 0;
      const judged = generate ? 2 * TRIGGER_TEST_GENERATED_EACH : prompts;
      const skillChars = skill.name.length + skill.description.length + 120;
      const write = generate
        ? {
            in: tokens(WRITE_SYSTEM_PROMPT.length + skillChars),
            out: judged * WRITE_TOKENS_PER_PROMPT,
          }
        : { in: 0, out: 0 };
      const judge = {
        in: tokens(JUDGE_SYSTEM_PROMPT.length + skillChars + judged * ASSUMED_PROMPT_CHARS),
        out: JUDGE_BASE_TOKENS + judged * JUDGE_TOKENS_PER_PROMPT,
      };
      const costUsd = prices
        ? roundUsd(
            ((write.in + judge.in) * prices.input + (write.out + judge.out) * prices.output) /
              1_000_000,
          )
        : null;
      return {
        ok: true,
        estimate: { calls: callsFor(prompts), prompts, model: target.alias, costUsd },
      };
    },
    async run(input) {
      const key = `${input.teamId}:${input.userId}`;
      if (inFlight.has(key))
        return {
          ok: false,
          code: "busy",
          message: "A trigger test of yours is already running; wait for it.",
        };
      inFlight.add(key);
      try {
        return await runOnce(input);
      } finally {
        inFlight.delete(key);
      }
    },
  };
}
