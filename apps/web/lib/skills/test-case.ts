import { appendCases } from "./case-suggestions";

/**
 * A test-chat exchange saved as an eval case (KOBE-964, spec skill-builder SB-13, the Copilot
 * Studio pattern): the prompt as the case's prompt, whether the draft was used as its `triggers`,
 * and a rubric drawn from the reply for the judge, all for the member to edit before adding.
 */

export const CASE_ID_MAX = 64;
/** `EVAL_RUBRIC_MAX_CHARS` of the suite contract. */
export const RUBRIC_MAX_CHARS = 2000;
const RUBRIC_LEAD = "A good answer matches this reply in substance: ";

export interface ExchangeCase {
  readonly id: string;
  readonly prompt: string;
  readonly triggers: boolean;
  readonly judge: string;
}

function slug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, CASE_ID_MAX - 4)
    .replace(/-+$/g, "");
  return s || "test-case";
}

/** The case an exchange suggests, its id unique against `taken`. */
export function caseFromExchange(input: {
  readonly prompt: string;
  readonly answer: string;
  readonly triggered: boolean;
  readonly taken: readonly string[];
}): ExchangeCase {
  const base = slug(input.prompt);
  const used = new Set(input.taken);
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  const reply = input.answer.trim().replace(/\s+/g, " ");
  const room = RUBRIC_MAX_CHARS - RUBRIC_LEAD.length;
  const excerpt = reply.length <= room ? reply : `${reply.slice(0, room - 1)}…`;
  return {
    id,
    prompt: input.prompt.trim(),
    triggers: input.triggered,
    judge: excerpt === "" ? "" : `${RUBRIC_LEAD}${excerpt}`,
  };
}

/** `evals/cases.yaml` with the case appended, or null when the file isn't a list of cases. */
export function appendExchangeCase(text: string | undefined, c: ExchangeCase): string | null {
  return appendCases(text, [
    { id: c.id, prompt: c.prompt, triggers: c.triggers, judge: c.judge.trim() || undefined },
  ]);
}
