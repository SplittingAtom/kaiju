import type { AuditEventDoc } from "./fragments.js";
import type { MODELS_EVENTS } from "./models.js";

/**
 * The docs/audit-log.md rows of the models area's events (KOBE-815), in name order; the table is
 * generated from these (`pnpm --filter @kaiju/db audit:doc`). Add an event's row here in name order.
 */
export const MODELS_EVENT_DOCS = {
  "models.budget.changed": {
    fields:
      "`scope` (install, team, user), `userId?`, `monthlyUsd`, `dailyUsd`, `monthlyVolume?`, `dailyVolume?` (token budgets), `memberDefault?`, `requestsPerMinute?`, `removed?`",
    when: "A dollar or token budget, or the per-user request rate, was set, changed or removed (KOBE-42): site admins for the install, team admins for the team or a member",
  },
  "models.budget.reached": {
    fields:
      "`scope`, `userId?`, `period` (month, day), `periodStart`, `unit` (usd, tokens), `limit`, `spent`",
    when: "A budget was used up (actor: system; once per budget and period): new model calls and runs are refused at its level and active runs end after their current step (D30)",
  },
  "models.catalog.changed": {
    fields:
      "`alias`, `change` (added, updated, removed), `providerId?`, `model?`, `pricesChanged?` (KOBE-43), `priceId?` (the price-history row the change started, KOBE-977; the amounts are there, not in the event)",
    when: "A catalog alias was added, re-pointed, re-priced or removed (removal also disables it for every team); a price change starts a new row of the price history, so past spend keeps its price; once per site the system ticks image input (`imageSupportChanged`) for models Bifrost reports as image-capable (KOBE-1144)",
  },
  "models.followups.changed": {
    fields: "`enabled`",
    when: "A team admin turned post-run follow-up suggestions on or off for the team (KOBE-222, CE21)",
  },
  "models.logo.changed": {
    fields:
      "`target` (provider, model), `providerId?`, `alias?`, `change` (bundled, uploaded, reset), `icon?` (the bundled icon's id), `sha256?` (the uploaded file's; never the bytes)",
    when: "A site admin chose another bundled logo, uploaded a logo, or went back to the automatic logo for a provider or a catalog model (KOBE-892)",
  },
  "models.prices.refreshed": {
    fields: "`outcome` (ok, failed, not_allowed), `providers`, `models` (counts)",
    when: "A Site admin refreshed the models.dev price list through the egress proxy (KOBE-977); `not_allowed` when the site egress ceiling does not allow its host",
  },
  "models.provider.added": {
    fields:
      "`providerId`, `kind`, `keySet`, `privateNetwork`, `cacheMarks?` (gateway prompt caching), `endpointHost`",
    when: "A site admin added a model provider (KOBE-40); never the API key",
  },
  "models.provider.changed": {
    fields:
      "`providerId`, `kind`, `keyChanged`, `baseUrlChanged`, `privateNetwork`, `cacheMarks?` (gateway prompt caching), `endpointHost` (where the key is sent)",
    when: "A provider's name, endpoint, private-network flag, prompt caching or API key changed (the key itself is never recorded)",
  },
  "models.provider.models_refreshed": {
    fields: "`providerId`, `kind`, `outcome` (ok, failed, unavailable), `models` (count)",
    when: "A site admin asked the gateway to list a provider's models with its stored key (KOBE-44 model picker); never the provider's answer or the key",
  },
  "models.provider.removed": {
    fields: "`providerId`, `kind`",
    when: "A provider without catalog models was removed",
  },
  "models.team.changed": {
    fields: "`alias`, `enabled`, `isDefault`",
    when: "A team admin enabled or disabled a catalog model for the team, or changed its default; also Kaiju enabling the Site judge and the default model in the Registry team when it is created or the Site judge changes (KOBE-995)",
  },
  "team.context_starters_changed": {
    fields: "`enabled`, `deletedCached?`",
    when: "A Workspace admin turned suggestions for attachments (context-aware starters) on or off (KOBE-1001, CS-4); turning them off deletes the Workspace's cached suggestions (count given)",
  },
  "team.context_starters_hide_changed": {
    fields: "`hidden`",
    when: "A member hid the suggestions for their attachments in this Workspace, or showed them again (KOBE-1001, CS-4)",
  },
  "team.default_agent_changed": {
    fields: "`agentId` (null: the site default), `previousAgentId`",
    when: "A team admin chose the team's default agent for new conversations from its roster, or went back to the site default (KOBE-571)",
  },
  "team.smart_starter_curated": {
    fields: "`starterId`, `change` (hidden, unhidden, created, deleted)",
    when: "A Workspace admin hid a generated Smart Starter suggestion or showed it again, or added or deleted a starter of their own wording (KOBE-896, SSD5); the id only, never the wording",
  },
  "team.smart_starters_changed": {
    fields: "`enabled`, `deletedStarters?`, `deletedResources?`",
    when: "A Workspace admin turned Smart Starters on or off (KOBE-893, SS2); turning it off deletes the generated starters and resource counts (counts given), an admin's own starters stay",
  },
  "team.smart_starters_opt_out_changed": {
    fields: "`optedOut`",
    when: "A member kept their conversations out of the Workspace's Smart Starters, or let them count again (KOBE-893, SS2); counted from the next refresh",
  },
  "team.smart_starters_refreshed": {
    fields:
      "`trigger` (nightly, on_demand), `topics`, `starters`, `dropped`, `hidden`, `removed`, `resources`",
    when: "A Smart Starters refresh replaced the Workspace's generated starters and popular resource counts (KOBE-894): nightly (system) or on demand (the admin); counts only, never a member or any wording. A failed refresh writes nothing and keeps the previous starters",
  },
} satisfies Record<keyof typeof MODELS_EVENTS, AuditEventDoc>;
