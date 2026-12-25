import { USAGE_KINDS } from "@kaiju/db";
import { siteSchema } from "../../../../routes/budgets.js";
import { querySchema as usageQuerySchema } from "../../../../routes/usage.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, dateTime, int, nullable, num, obj, oneOfStrings, str, uuid } from "../../json.js";

// --- Budget and usage --------------------------------------------------------------------------

const BudgetLimits = untyped(
  "SiteBudgetLimits",
  obj({
    monthly_usd: nullable(num),
    daily_usd: nullable(num),
    monthly_tokens: nullable(int),
    daily_tokens: nullable(int),
    user_requests_per_minute: int,
    updated_at: dateTime,
    /** KOBE-977: catalog models without prices (dollar budgets don't cap them); GET only. */
    "unpriced_models?": arr(str),
  }),
);

const usageTotals = {
  calls: int,
  input_tokens: int,
  output_tokens: int,
  cache_read_tokens: int,
  cache_write_tokens: int,
  cost_usd: num,
  cost_usd_exact: str,
  unpriced_calls: int,
  estimated_calls: int,
  reasoning_tokens: int,
};

export const budgetUsageDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/budget": { response: BudgetLimits },

  "put /v1/site/budget": {
    body: named("SiteBudgetBody", siteSchema),
    response: BudgetLimits,
    errors: ["409"],
  },

  "get /v1/site/usage": {
    query: usageQuerySchema,
    response: untyped(
      "SiteUsage",
      obj({
        range: obj({ from: dateTime, to: dateTime, bucket: oneOfStrings("hour", "day") }),
        totals: obj(usageTotals),
        series: arr(obj({ t: dateTime, ...usageTotals })),
        by_user: arr(
          obj({ user_id: uuid, name: nullable(str), email: nullable(str), ...usageTotals }),
        ),
        by_model: arr(obj({ model: str, ...usageTotals })),
        by_agent: arr(
          obj({
            agent_id: nullable(uuid),
            slug: nullable(str),
            scope: nullable(oneOfStrings("team", "personal", "gallery")),
            ...usageTotals,
          }),
        ),
        by_kind: arr(obj({ kind: oneOfStrings(...USAGE_KINDS), ...usageTotals })),
        by_team: arr(obj({ team_id: uuid, slug: str, name: str, ...usageTotals })),
        retention_months: {
          ...nullable(int),
          description: "Per-call usage older than this many months is deleted; null: kept.",
        },
      }),
    ),
  },
};
