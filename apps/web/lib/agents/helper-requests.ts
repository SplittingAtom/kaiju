import {
  ASK_INSTRUCTION_MAX_CHARS,
  ASK_SELECTION_MAX_CHARS,
  cut,
  fenced,
} from "../skills/ask-kaiju";

/**
 * The agent builder's helpers (KOBE-1035, spec 5.11, AB-13) beside a chat: each puts its request
 * to agent-creator in the conversation's composer, for the member to check and send (never sent by
 * itself, as the skill builder's requests). The agent then works through its draft tools, so each
 * change lands as a revision with a diff and Undo; a widening waits as a pending change.
 */
export const AGENT_HELPERS = [
  "review-prompt",
  "suggest-starters",
  "tighten-tools",
  "compare-models",
  "suggest-scenarios",
] as const;
export type AgentHelper = (typeof AGENT_HELPERS)[number];

export const HELPER_LABELS: Readonly<Record<AgentHelper, string>> = {
  "review-prompt": "Review prompt",
  "suggest-starters": "Suggest starters",
  "tighten-tools": "Tighten tools from tests",
  "compare-models": "Compare models",
  "suggest-scenarios": "Suggest scenarios",
};

/** The editor section each helper sits in. */
export const HELPER_SECTION: Readonly<
  Record<AgentHelper, "instructions" | "capabilities" | "test">
> = {
  "review-prompt": "instructions",
  "suggest-starters": "instructions",
  "tighten-tools": "capabilities",
  "compare-models": "capabilities",
  "suggest-scenarios": "test",
};

const ASKS: Readonly<Record<AgentHelper, string>> = {
  "review-prompt":
    "Review its instructions for clarity, conflicts and missing rules, rewrite them with edit_agent_draft, and summarise what you changed.",
  "suggest-starters":
    "Suggest up to eight conversation starters from its purpose and the requests it is for, and set them with edit_agent_draft.",
  "tighten-tools":
    "Read which tools its tests used with read_agent_draft_usage and narrow its allowed tools to exactly those (deny write tools it was refused). Narrow only: if a used tool is outside its lists, say so and change nothing.",
  "compare-models":
    "Compare the models I may choose here with compare_agent_models, recommend one with its price per typical turn, and set it only when I say yes.",
  "suggest-scenarios":
    "Read it and its current scenarios with read_agent_draft (include scenarios), suggest test scenarios it does not have yet (a realistic request and what a good answer does) from its purpose, and add them with edit_agent_scenarios.",
};

/** The request a helper puts in the composer for agent `agent`. */
export function helperRequest(
  helper: AgentHelper,
  agent: { readonly id: string; readonly name: string },
): string {
  return `Use the agent-creator skill on my agent "${agent.name}" (agent id ${agent.id}). ${ASKS[helper]}`;
}

/**
 * "Ask Kaiju to change this" on the Instructions (KOBE-1039, spec 5.3, as the skill builder's
 * select and ask): the selected part of the system prompt and what should change, scoped to it.
 */
export function promptSelectionRequest(input: {
  readonly agent: { readonly id: string; readonly name: string };
  readonly selection: string;
  readonly instruction: string;
}): string {
  return [
    `Use the agent-creator skill on my agent "${input.agent.name}" (agent id ${input.agent.id}). Change only this part of its system prompt:`,
    "",
    fenced(cut(input.selection, ASK_SELECTION_MAX_CHARS, "selection")),
    "",
    `Change: ${cut(input.instruction.trim(), ASK_INSTRUCTION_MAX_CHARS, "instruction")}`,
    "",
    "Read the draft with read_agent_draft and make the change with edit_agent_draft (a prompt patch), leaving the rest of the prompt as it is.",
  ].join("\n");
}
