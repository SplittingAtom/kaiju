/**
 * The skill builder's trigger test over the API (KOBE-964; contract `@kaiju/protocol`
 * skill-trigger-test.ts): the estimate of the very prompts Run sends, then Run with the estimate
 * the member saw. A draft, prompt list or model that moved on answers 409 `estimate_stale` with
 * the new estimate (`details`).
 */
import type { TriggerTestEstimate, TriggerTestOutcome, TriggerTestPrompt } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../api/client";

export type { TriggerTestEstimate, TriggerTestOutcome, TriggerTestPrompt };

const enc = encodeURIComponent;

/** The longest prompt the server takes (`TRIGGER_TEST_PROMPT_MAX_CHARS`). */
export const TRIGGER_PROMPT_MAX_CHARS = 500;
export const TRIGGER_MAX_PROMPTS = 12;

export function estimateTriggerTest(
  teamId: string,
  draftId: string,
  prompts: readonly TriggerTestPrompt[],
): Promise<ApiResult<TriggerTestEstimate>> {
  return apiRequest(`/v1/skills/drafts/${enc(draftId)}/trigger-test/estimate`, {
    method: "POST",
    teamId,
    json: prompts.length > 0 ? { prompts } : {},
  });
}

export function runTriggerTest(
  teamId: string,
  draftId: string,
  estimate: TriggerTestEstimate,
  prompts: readonly TriggerTestPrompt[],
): Promise<ApiResult<TriggerTestOutcome>> {
  return apiRequest(`/v1/skills/drafts/${enc(draftId)}/trigger-test`, {
    method: "POST",
    teamId,
    errorDetails: true,
    json: {
      ...(prompts.length > 0 ? { prompts } : {}),
      estimated: {
        rev: estimate.rev,
        calls: estimate.calls,
        prompts: estimate.prompts,
        model: estimate.model,
        promptsHash: estimate.promptsHash,
      },
    },
  });
}

/** "About $0.0021 for 2 model calls on k2", or without a price. */
export function triggerEstimateText(e: TriggerTestEstimate): string {
  const calls = `${e.calls} model ${e.calls === 1 ? "call" : "calls"} on ${e.model}`;
  if (e.costUsd === null) return `${calls} (no price for this model)`;
  const usd = e.costUsd < 0.01 ? "less than $0.01" : `about $${e.costUsd.toFixed(2)}`;
  return `${usd.charAt(0).toUpperCase()}${usd.slice(1)} for ${calls}`;
}

/** Prompts from the two boxes: one per line, blanks dropped. */
export function promptsOf(should: string, nearMiss: string): TriggerTestPrompt[] {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "");
  return [
    ...lines(should).map((prompt) => ({ prompt, shouldTrigger: true })),
    ...lines(nearMiss).map((prompt) => ({ prompt, shouldTrigger: false })),
  ];
}

/** "6 of 8 as expected: 1 missed, 1 false trigger." */
export function triggerSummary(results: TriggerTestOutcome["results"]): string {
  const missed = results.filter((r) => r.shouldTrigger && !r.triggers).length;
  const falses = results.filter((r) => !r.shouldTrigger && r.triggers).length;
  const ok = results.length - missed - falses;
  const head = `${ok} of ${results.length} as expected`;
  if (missed + falses === 0) return `${head}.`;
  const parts = [
    ...(missed > 0 ? [`${missed} missed`] : []),
    ...(falses > 0 ? [`${falses} false ${falses === 1 ? "trigger" : "triggers"}`] : []),
  ];
  return `${head}: ${parts.join(", ")}.`;
}
