import {
  scenarioCreateSchema,
  scenarioEstimateSchema,
  scenarioFromThreadSchema,
  scenarioRunSchema,
  scenarioUpdateSchema,
} from "../../../../agents/scenarios/routes.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import {
  arr,
  bool,
  dateTime,
  int,
  nullable,
  num,
  obj,
  oneOfStrings,
  str,
  uuid,
} from "../../json.js";

// KOBE-1032: test scenarios and scenario runs.
const agentScenario = obj({
  id: uuid,
  title: str,
  prompt: str,
  expected: nullable(str),
  position: int,
  createdBy: uuid,
  createdAt: dateTime,
  updatedBy: uuid,
  updatedAt: dateTime,
});

const AgentScenario = untyped(
  "AgentScenarioAnswer",
  obj({ scenario: agentScenario, revision: int }),
);

const scenarioEstimate = obj({
  executions: int,
  costUsd: nullable(num),
  minutes: int,
  basis: oneOfStrings("team_history", "own_history", "suite_size"),
});

const scenarioRun = obj({
  id: uuid,
  requestedBy: uuid,
  draftRevision: nullable(int),
  compareVersion: nullable(int),
  status: oneOfStrings("queued", "running", "completed", "failed", "cancelled", "budget_stopped"),
  scenarios: arr(obj({ id: uuid, title: str, prompt: str, expected: nullable(str) })),
  estimate: scenarioEstimate,
  models: obj({}),
  judgeModel: nullable(obj({})),
  progress: obj({ done: int, total: int }),
  totals: nullable(obj({})),
  failure: nullable(obj({ code: str, message: str })),
  startedAt: dateTime,
  finishedAt: nullable(dateTime),
});

const scenarioResult = obj({
  scenarioId: uuid,
  side: oneOfStrings("draft", "version"),
  state: str,
  threadId: nullable(uuid),
  tested: nullable(int),
  outcome: nullable(str),
  reply: nullable(str),
  toolCalls: arr(obj({ tool: str, outcome: oneOfStrings("allowed", "denied", "skipped") })),
  verdict: nullable(oneOfStrings("pass", "fail")),
  verdictReason: nullable(str),
  tokensIn: nullable(int),
  tokensOut: nullable(int),
  costUsd: nullable(num),
  judgeCostUsd: nullable(num),
  startedAt: nullable(dateTime),
  finishedAt: nullable(dateTime),
});

export const scenarioDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/agents/{id}/scenarios": {
    response: untyped(
      "AgentScenarioList",
      obj({ scenarios: arr(agentScenario), max: int, canEdit: bool }),
    ),
    errors: ["403", "404"],
  },

  "post /v1/agents/{id}/scenarios": {
    body: named("AgentScenarioCreate", scenarioCreateSchema),
    status: 201,
    response: AgentScenario,
    responseDescription:
      "The new scenario and the draft's new revision (a scenario change is a draft revision). 409 `scenario_limit`, `agent_turn` or `agent_archived`.",
    errors: ["403", "404", "409"],
  },

  "put /v1/agents/{id}/scenarios/{sid}": {
    body: named("AgentScenarioUpdate", scenarioUpdateSchema),
    response: AgentScenario,
    errors: ["403", "404"],
  },

  "delete /v1/agents/{id}/scenarios/{sid}": { status: 204, errors: ["403", "404"] },

  "post /v1/agents/{id}/scenarios/from-thread": {
    body: named("AgentScenarioFromThread", scenarioFromThreadSchema),
    response: untyped(
      "AgentScenarioProposal",
      obj({ scenario: obj({ title: str, prompt: str, expected: nullable(str) }) }),
    ),
    errors: ["403", "404"],
  },

  "post /v1/agents/{id}/scenarios/estimate": {
    body: named("AgentScenarioEstimateBody", scenarioEstimateSchema),
    response: untyped(
      "AgentScenarioEstimate",
      obj({
        estimate: scenarioEstimate,
        revision: int,
        compareVersion: nullable(int),
        blocked: nullable(obj({ code: str, message: str })),
      }),
    ),
    errors: ["403", "404", "409", "422"],
  },

  "post /v1/agents/{id}/scenarios/runs": {
    body: named("AgentScenarioRunBody", scenarioRunSchema),
    status: 202,
    response: untyped(
      "AgentScenarioRunStarted",
      obj({ scenarioRunId: uuid, estimate: scenarioEstimate }),
    ),
    responseDescription:
      "Started. 400 `estimate_required`; 409 `estimate_stale`, `too_many_scenario_runs`, a budget code or `no_model`.",
    errors: ["403", "404", "409", "422"],
  },

  "get /v1/agents/{id}/scenarios/runs": {
    response: untyped("AgentScenarioRunList", obj({ runs: arr(scenarioRun) })),
    errors: ["403", "404"],
  },

  "get /v1/agents/{id}/scenarios/runs/{runId}": {
    response: untyped(
      "AgentScenarioRunDetail",
      obj({
        run: scenarioRun,
        results: arr(scenarioResult),
        draft: obj({ currentRevision: int, changedSince: bool }),
      }),
    ),
    errors: ["403", "404"],
  },

  "post /v1/agents/{id}/scenarios/runs/{runId}/cancel": {
    body: null,
    response: untyped("AgentScenarioRunCancelled", obj({ cancelled: bool })),
    errors: ["403", "404", "409"],
  },
};
