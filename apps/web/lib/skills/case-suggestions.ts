// Case suggestions (KOBE-328) live in the protocol since KOBE-962, so the agent's `suggest_cases`
// tool on the server proposes exactly what the Eval tab's Suggest cases does.
export {
  appendCases,
  caseIdsOf,
  suggestTriggerCases,
  type SuggestedCase,
} from "@kaiju/protocol/skill-evals";
