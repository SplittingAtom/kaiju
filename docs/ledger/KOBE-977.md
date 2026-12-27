# KOBE-977: Model token prices (catalog price fields, models.dev suggestions, price history)

- **Status:** merged (PR #946)
- **Branch / worktree:** `kobe-977` in `../Kaiju-wt977`
- **Depends on:** none (built on main; KOBE-997's Models page rework, PR #938, was still open, so
  the fields went into today's catalog editor; #938 moves them into its panel)

## Plan

Decisions MP-1..MP-6 (Chris, 2026-12-11): models.dev bundled snapshot matched on provider +
model id; suggestions prefill, the admin confirms with Save; bundled per release plus an optional
Site-admin "Refresh prices" through the egress proxy (off unless the site ceiling allows
`models.dev`); unpriced models stay $0 with an "Unpriced" badge and a dollar-budget warning; one
optional long-prompt tier per model.

## Decisions

- **Price history** (`model_prices`, site-wide like `model_catalog`, no team data, no RLS):
  append-only (app role SELECT + INSERT), written only by the `model_catalog` trigger
  `kaiju_model_prices_record` (invoker's rights, pinned search_path) on add, price/tier/model
  change, removal or rename (`retired`). An alias's first row is effective from `-infinity` (a
  late-recorded call that started before the alias existed is charged as before); later rows from
  `clock_timestamp()`. Migration 0294 (schema) + 0295 (custom: trigger, backfill).
- **Cost when recorded:** `recordModelUsage` charges each call at every alias's row in effect at
  `now()`, picks the alias giving the highest cost (was: highest price per kind; `usage.db.test`
  expectation updated, 0.046 → 0.073) and stores it in `run_usage.price_id` (no FK: the history is
  never deleted). Long prompt = input + cache read + cache write tokens > threshold; then every
  token at the tier's prices; blank tier cache prices = normal cache price × long input / input
  (review M2). Calls are priced at the row in effect at `now()` (DB clock) when recorded, not at
  the caller's `v.at` (review M1: clock skew left calls just after a change unpriced).
- **Reservations** (`loadGatewayPrices`) use the higher of base and tier prices (never
  under-count). Eval/trigger-test estimates are unchanged (base prices).
- **Audit:** `models.catalog.changed` keeps "prices changed, not the amounts" (KOBE-43 test) and
  adds `priceId`, the history row holding the amounts. New `models.prices.refreshed` (counts
  only); `egress.site_connection` job `model-prices`, new site egress purpose `model-prices`.
- **Suggestions:** `price-list.ts` reduces the untrusted list (bounded prices/limits, first context
  tier). Provider match: vendor kind (gemini → google), then a models.dev provider with the same
  id (OpenAI-compatible), then one whose `api` host equals the base URL host (Ollama Cloud). Model
  id: exact, `models/` prefix, `-cloud` suffix, then case-insensitive. Bundled snapshot: 24
  providers (`BUNDLED_PROVIDERS`), refreshed per release with
  `pnpm --filter @kaiju/server model-prices:update`; a refresh stores every provider
  (`model_price_list`, one row).
- **Budgets:** site and team budget GETs add `unpriced_models`; the pages show a warning.
- **Not done:** the Kaiju admin MCP site-models tool still sets input/output prices only (no tier).

## Docs

Guide: `admin/site-admin.md` (Model prices), `models.md` (dollars and tokens),
`admin/team-admin.md` (Budgets row). Release note `2026-12-15-0631-model-token-prices.yaml`
(admin). Licence: inventory row `models-dev-prices` (MIT), THIRD_PARTY_LICENSES.md regenerated.

## Evidence

- `packages/db/src/model-prices.db.test.ts` (history, append-only, effective price, tier cost,
  reservations), `packages/db/src/usage.db.test.ts`, `catalog.db.test.ts`, `budgets.db.test.ts`.
- `services/server/src/models/model-prices.db.test.ts` (API, audit, suggestions, refresh on/off),
  `src/budgets/usage.db.test.ts`, `src/models/models.db.test.ts`.
- `services/server/src/models/price-list.test.ts` (reduction, matching).
- `apps/web/components/admin/site/model-prices.test.tsx` (editor, prefill, refresh, axe, budget
  warning).
