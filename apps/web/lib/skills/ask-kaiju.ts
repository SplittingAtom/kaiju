/**
 * The skill builder's scoped requests to the conversation's agent (KOBE-964, spec skill-builder
 * SB-13): "Ask Kaiju to change this" on a selection, and "Improve from failures" after an eval.
 * The text goes into the conversation's composer for the member to check and send (the column's
 * way to the agent, as an app's message or a page's errors: never sent by itself). The agent
 * then edits the draft with its draft tools, so each change lands as a revision with a diff and
 * Undo in the builder; nothing here writes the draft.
 */

export interface DraftRef {
  readonly id: string;
  readonly name: string;
}

/** Longest selection quoted; a longer one is cut (the agent reads the file anyway). */
export const ASK_SELECTION_MAX_CHARS = 4000;
export const ASK_INSTRUCTION_MAX_CHARS = 2000;
/** Failing cases listed, and the length of each check's detail. */
export const IMPROVE_MAX_CASES = 10;
const DETAIL_MAX_CHARS = 300;

export const cut = (text: string, max: number, what: string) =>
  text.length <= max ? text : `${text.slice(0, max)}\n[… ${what} cut at ${max} characters]`;

/** A Markdown fence longer than any run of backticks in `text`. */
export function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function selectionRequest(input: {
  readonly draft: DraftRef;
  readonly path: string;
  readonly selection: string;
  readonly instruction: string;
}): string {
  return [
    `Change the skill draft "${input.draft.name}" (draft ${input.draft.id}), file ${input.path}: only this part of it.`,
    "",
    fenced(cut(input.selection, ASK_SELECTION_MAX_CHARS, "selection")),
    "",
    `Change: ${cut(input.instruction.trim(), ASK_INSTRUCTION_MAX_CHARS, "instruction")}`,
    "",
    "Read the draft with read_skill_draft and make the change with edit_skill_draft, leaving the rest of the file as it is.",
  ].join("\n");
}

/** What the builder reads of a scorecard (`SkillEvalScorecard.details`). */
export interface ScorecardDetails {
  readonly details: readonly {
    readonly caseId: string;
    readonly kind: "behaviour" | "positive_trigger" | "negative_trigger";
    readonly with: {
      readonly status: string;
      readonly checks: readonly {
        readonly check: string;
        readonly passed: boolean;
        readonly reason?: string | undefined;
        readonly detail?: string | undefined;
      }[];
    };
  }[];
}

export interface FailingCase {
  readonly caseId: string;
  readonly kind: ScorecardDetails["details"][number]["kind"];
  /** "contains failed (no_match: Total)", or the status ("timed out"). */
  readonly why: readonly string[];
}

/** The cases whose run with the skill did not pass, and why. */
export function failingCasesOf(card: ScorecardDetails): FailingCase[] {
  return card.details
    .filter((d) => d.with.status !== "passed")
    .map((d) => {
      const failed = d.with.checks.filter((c) => !c.passed);
      const why =
        failed.length > 0
          ? failed.map((c) => {
              const detail = c.detail
                ? `: ${cut(oneLine(c.detail), DETAIL_MAX_CHARS, "detail")}`
                : "";
              return `${c.check} failed (${c.reason ?? "failed"}${detail})`;
            })
          : [d.with.status.replace(/_/g, " ")];
      return { caseId: d.caseId, kind: d.kind, why };
    });
}

const KIND_NOTE: Readonly<Record<FailingCase["kind"], string>> = {
  behaviour: "",
  positive_trigger: " (should trigger)",
  negative_trigger: " (should not trigger)",
};

export function improveRequest(input: {
  readonly draft: DraftRef;
  readonly failing: readonly FailingCase[];
  /** Which eval these results are from ("revision 3", "version 2"). */
  readonly of?: string | undefined;
}): string {
  const shown = input.failing.slice(0, IMPROVE_MAX_CASES);
  const more = input.failing.length - shown.length;
  return [
    `Improve the skill draft "${input.draft.name}" (draft ${input.draft.id}) so these eval cases pass${input.of ? ` (from the eval of ${input.of})` : ""}:`,
    "",
    ...shown.map((f) => `- ${f.caseId}${KIND_NOTE[f.kind]}: ${f.why.join("; ")}`),
    ...(more > 0 ? [`- … and ${more} more`] : []),
    "",
    "Read the draft and its evals/cases.yaml with read_skill_draft, then propose targeted edits to SKILL.md and its files with edit_skill_draft. Don't change the cases to make them pass. Say what you changed for each case.",
  ].join("\n");
}
