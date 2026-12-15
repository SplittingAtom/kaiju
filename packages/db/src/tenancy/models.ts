import { ALL_PRIVILEGES, defineDomain } from "./types.js";

/** Models & Budgets (KOBE-40–44). */
export const models = defineDomain({
  // Team model enablement and each member's gateway virtual key (KOBE-40).
  // The model usage ledger (KOBE-43), written by the model-gateway shim; KOBE-557 adds the
  // reasoning split (reasoning_tokens, reasoning_estimated) under the same RLS policy.
  // Run-bound gateway tokens (KOBE-118): minted and revoked by the server, read by the shim.
  team: [
    "team_models",
    "model_gateway_keys",
    "run_usage",
    "team_budgets",
    "model_spend_daily",
    "run_tokens",
    // In-flight budget reservations shared by gateway replicas, with expiry (KOBE-120).
    "budget_reservations",
  ],
  siteWide: [
    "model_providers",
    "model_catalog",
    "model_gateway_state",
    "site_model_limits",
    "site_model_spend_daily",
    "budget_alerts",
    "budget_alert_emails",
    "site_budget_reservations",
    "budget_email_daily_counts",
    // Logo overrides per provider or catalog model (KOBE-892)
    "model_logos",
    // Price history per catalog alias, and the refreshed models.dev price list (KOBE-977)
    "model_prices",
    "model_price_list",
  ],
  grants: {
    // Providers and their sealed keys (KOBE-40): no team data; catalog entries RESTRICT deletes.
    model_providers: ALL_PRIVILEGES,
    // The model catalog (KOBE-40): deleting an alias cascades into every team's `team_models` row
    // for it: intended (it left the catalog), audited as `models.catalog.changed`, and the only
    // cascade from this table.
    model_catalog: ALL_PRIVILEGES,
    // KOBE-892: one logo override per provider or catalog model, replaced on change and deleted
    // on reset; it goes with its provider or model (cascade). No team data.
    model_logos: ALL_PRIVILEGES,
    // KOBE-977: effective-dated prices per alias, written by the model_catalog trigger only and
    // read when a call is charged: append-only (no UPDATE or DELETE), no team data.
    model_prices: ["SELECT", "INSERT"],
    // KOBE-977: the one refreshed price list (public models.dev data), replaced on refresh.
    model_price_list: ["SELECT", "INSERT", "UPDATE"],
    // Gateway sync progress (one row, seeded by the migration): read and advanced, never added.
    model_gateway_state: ["SELECT", "UPDATE"],
    // KOBE-42: the site budget and default rate (one row, seeded): read and changed, never added.
    site_model_limits: ["SELECT", "UPDATE"],
    // Spend of all teams per day, kept by the run_usage trigger (invoker's rights: the repo has
    // no SECURITY DEFINER functions, catalog.db.test.ts). The privileges serve that trigger only:
    // a guard trigger refuses any write that does not come from it (0046_budgets_rls.sql).
    site_model_spend_daily: ["SELECT", "INSERT", "UPDATE"],
    // Budget thresholds crossed (once per period): insert-only, and an insert is verified against
    // the configured budget and the real spend counters (budget_alerts_verify). RLS: a team's rows
    // only in its context, site rows everywhere.
    budget_alerts: ["SELECT", "INSERT"],
    // Its email outbox: rows only from the budget_alerts trigger (guarded); delivery updates the
    // status columns only (columnGrants). RLS through the alert.
    budget_alert_emails: ["SELECT", "INSERT"],
    // KOBE-120: reservations against the site budget (spans teams, so not a team table):
    // created, shortened on settle, deleted on settle or by the expiry sweep. No team or user ids.
    site_budget_reservations: ALL_PRIVILEGES,
    // KOBE-786: budget emails per person per UTC day, over the Site and every Workspace (the
    // daily cap). A user id, a day and a count only: no team id, nothing from a Workspace.
    // Slots taken and given back by the outbox, old days deleted by the retention pass.
    budget_email_daily_counts: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  },
  columnGrants: {
    budget_alert_emails: {
      UPDATE: ["status", "attempts", "next_attempt_at", "last_error", "sent_at"],
    },
  },
  teamReferencing: {
    budget_alerts:
      "A budget threshold crossed (KOBE-42, D30) must be recorded once for the site budget " +
      "(no team) as well as for a team or one member, and be read by the server's budget " +
      "monitor and outbox across teams. It holds the team and user ids, the scope, the period " +
      "and two amounts, never team content; team views filter on team_id. No FK to `teams`.",
  },
});
