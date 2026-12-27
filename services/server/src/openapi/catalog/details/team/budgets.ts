import { BUDGET_PERIODS, BUDGET_SCOPES, BUDGET_UNITS } from "@kaiju/db";
import { teamEvalCapSchema } from "@kaiju/protocol";
import { z } from "zod";
import { memberDeleteSchema, memberSchema, teamSchema } from "../../../../routes/budgets.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, int, nullable, num, obj, oneOfStrings, str, uuid } from "../../json.js";

// --- Budgets ----------------------------------------------------------------------------------

const amounts = {
  monthly_usd: nullable(num),
  daily_usd: nullable(num),
  monthly_tokens: nullable(int),
  daily_tokens: nullable(int),
};

const spend = obj({ month_usd: num, day_usd: num, month_tokens: int, day_tokens: int });

const TeamBudgets = untyped(
  "TeamBudgets",
  obj({
    period: obj({ month: str, day: str }),
    site: obj({
      user_requests_per_minute: int,
      percent_used: obj({
        month_usd: nullable(num),
        day_usd: nullable(num),
        month_tokens: nullable(num),
        day_tokens: nullable(num),
      }),
    }),
    team: obj({
      ...amounts,
      user_requests_per_minute: nullable(int),
      spent: spend,
      member_default: obj(amounts),
    }),
    effective_requests_per_minute: int,
    members: arr(
      obj({ user_id: uuid, name: nullable(str), email: nullable(str), ...amounts, spent: spend }),
    ),
    spent_by_kind: arr(obj({ kind: str, usd: num, tokens: num })),
    eval_cap: obj({ usd: nullable(num), tokens: nullable(num), month_usd: num, month_tokens: num }),
    /** KOBE-977: enabled models without prices (dollar budgets don't cap them); GET only. */
    "unpriced_models?": arr(str),
  }),
);

const budgetState = oneOfStrings("ok", "warning", "exhausted");

export const budgetsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/budgets": { response: TeamBudgets },

  "put /v1/team/budgets/eval-cap": {
    body: named("SetTeamEvalCapBody", z.object({ evalCap: teamEvalCapSchema })),
    response: TeamBudgets,
  },

  "delete /v1/team/budgets/members/{userId}": {
    body: named("DeleteTeamMemberBudgetBody", memberDeleteSchema),
    bodyOptional: true,
    response: TeamBudgets,
    responseDescription:
      "The budgets after the removal; with `expected`, only while the budget is still that one.",
    errors: ["404", "409"],
  },

  "put /v1/team/budgets/members/{userId}": {
    body: named("SetTeamMemberBudgetBody", memberSchema),
    response: TeamBudgets,
    errors: ["404", "409"],
  },

  "get /v1/team/budgets/status": {
    response: untyped(
      "MemberBudgetStatus",
      obj({
        state: budgetState,
        lines: arr(
          obj({
            scope: oneOfStrings(...BUDGET_SCOPES, "eval"),
            period: oneOfStrings(...BUDGET_PERIODS),
            unit: oneOfStrings(...BUDGET_UNITS),
            limit: nullable(num),
            spent: nullable(num),
            percent: num,
            state: budgetState,
          }),
        ),
      }),
    ),
  },

  "put /v1/team/budgets/team": {
    body: named("SetTeamBudgetBody", teamSchema),
    response: TeamBudgets,
    errors: ["409"],
  },
};
