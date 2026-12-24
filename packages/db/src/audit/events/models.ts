import { z } from "zod";
import {
  BUDGET_PERIODS,
  BUDGET_SCOPES,
  BUDGET_UNITS,
  MAX_BUDGET_TOKENS,
} from "../../schema/budgets.js";
import { THINKING_CONTROLS, THINKING_LEVELS, THINKING_LOWEST } from "../../schema/models.js";
import {
  count,
  endpointHost,
  event,
  id,
  modelAlias,
  providerId,
  providerKind,
  providerModel,
  tokenAmount,
  usdAmount,
  type AuditEventDef,
} from "./fragments.js";

export const MODELS_EVENTS = {
  // ── models: providers and catalog (site), team enablement (team; KOBE-40, D6, D30) ──
  // Never the API key itself: only whether one is set or changed.
  "models.provider.added": event("site", {
    providerId,
    kind: providerKind,
    keySet: z.boolean(),
    privateNetwork: z.boolean(),
    /** KOBE-1068: the gateway's automatic prompt caching (absent before it existed). */
    promptCache: z.boolean().optional(),
    endpointHost,
  }),
  "models.provider.changed": event("site", {
    providerId,
    kind: providerKind,
    keyChanged: z.boolean(),
    baseUrlChanged: z.boolean(),
    privateNetwork: z.boolean(),
    promptCache: z.boolean().optional(),
    /** The endpoint's host after the change (where the stored key is sent). */
    endpointHost,
  }),
  "models.provider.removed": event("site", { providerId, kind: providerKind }),
  /**
   * A site admin had the gateway call the provider's list-models API with the stored key
   * (KOBE-44 model picker). The outcome only: never the provider's answer or the key.
   */
  "models.provider.models_refreshed": event("site", {
    providerId,
    kind: providerKind,
    outcome: z.enum(["ok", "failed", "unavailable"]),
    models: count,
  }),
  /** A catalog alias was added, re-pointed or removed (removal also disables it for every team). */
  "models.catalog.changed": event("site", {
    alias: modelAlias,
    change: z.enum(["added", "updated", "removed"]),
    providerId: providerId.optional(),
    model: providerModel.optional(),
    /** Its prices were set or changed (KOBE-43; the amounts are in the catalog). */
    pricesChanged: z.boolean().optional(),
    /**
     * KOBE-977: the `model_prices` row the change started (the price history holds the amounts,
     * so past spend keeps its price).
     */
    priceId: id.optional(),
    /** Its input modalities (image input, KOBE-191) changed. */
    imageSupportChanged: z.boolean().optional(),
    /** Its output limit, context window or reasoning flag changed (KOBE-259). */
    limitsChanged: z.boolean().optional(),
    /** Its thinking settings when added or changed (KOBE-260). */
    thinking: z
      .strictObject({
        control: z.enum(THINKING_CONTROLS),
        allowed: z.boolean(),
        default: z.enum(THINKING_LEVELS).nullable(),
        max: z.enum(THINKING_LEVELS).nullable(),
        lowest: z.enum(THINKING_LOWEST),
      })
      .optional(),
  }),
  /**
   * A Site admin refreshed the models.dev price list through the egress proxy (KOBE-977, MP-3):
   * `not_allowed` when the site egress ceiling does not allow its host. Counts only.
   */
  "models.prices.refreshed": event("site", {
    outcome: z.enum(["ok", "failed", "not_allowed"]),
    providers: count,
    models: count,
  }),
  /**
   * A site admin set or reset a provider's or a catalog model's logo (KOBE-892): another bundled
   * icon (its id), an uploaded file (its sha256, never the bytes), or back to automatic.
   */
  "models.logo.changed": event("site", {
    target: z.enum(["provider", "model"]),
    providerId: providerId.optional(),
    alias: modelAlias.optional(),
    change: z.enum(["bundled", "uploaded", "reset"]),
    icon: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
      .optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  /** A team admin enabled or disabled a catalog alias for the team, or changed its default. */
  "models.team.changed": event("team", {
    alias: modelAlias,
    enabled: z.boolean(),
    isDefault: z.boolean(),
    /** The team's thinking maximum for the model (KOBE-260); null: the site's. */
    thinkingMax: z.enum(THINKING_LEVELS).nullable().optional(),
  }),
  /** A team admin turned post-run follow-up suggestions on or off for the team (KOBE-222, CE21). */
  "models.followups.changed": event("team", { enabled: z.boolean() }),
  /**
   * A team admin chose the team's default agent for new threads from its roster, or went back to
   * the site default (`agentId` null) (KOBE-571, agents-roster §7.7). Ids only.
   */
  "team.default_agent_changed": event("team", {
    agentId: id.nullable(),
    previousAgentId: id.nullable(),
  }),
  /**
   * A Workspace admin turned Smart Starters on or off for the Workspace (KOBE-893, SS2); turning
   * it off deletes the generated starters and resource counts (`deleted*`, SSD8).
   */
  "team.smart_starters_changed": event("team", {
    enabled: z.boolean(),
    deletedStarters: count.optional(),
    deletedResources: count.optional(),
  }),
  /**
   * A Workspace admin turned context-aware starters on or off (KOBE-1001, spec smart-starters
   * CS-4); turning them off deletes the Workspace's cached chips at once (`deletedCached`).
   */
  "team.context_starters_changed": event("team", {
    enabled: z.boolean(),
    deletedCached: count.optional(),
  }),
  /** A member hid the suggestions for their attachments, or showed them again (CS-4). */
  "team.context_starters_hide_changed": event("team", { hidden: z.boolean() }),
  /**
   * A Workspace admin curated the Workspace's Smart Starters (KOBE-896, SSD5): hid a generated
   * suggestion or showed it again, or added or deleted a starter of their own wording. The
   * starter's id only, never its wording.
   */
  "team.smart_starter_curated": event("team", {
    starterId: id,
    change: z.enum(["hidden", "unhidden", "created", "deleted"]),
  }),
  /** A member kept their conversations out of the Workspace's Smart Starters, or back in (SS2). */
  "team.smart_starters_opt_out_changed": event("team", { optedOut: z.boolean() }),
  /**
   * A Smart Starters refresh replaced the Workspace's generated starters and resource counts
   * (KOBE-894, SS1/SS3): nightly (system) or on demand (the admin who asked). Counts only: the
   * topics found (>= 3 members each), starters written, starters the privacy screen dropped,
   * matches kept hidden, old starters removed, resource rows. Never a member or any wording.
   */
  "team.smart_starters_refreshed": event("team", {
    trigger: z.enum(["nightly", "on_demand"]),
    topics: count,
    starters: count,
    dropped: count,
    hidden: count,
    removed: count,
    resources: count,
  }),
  /**
   * A budget or rate limit was set, changed or removed (KOBE-42, D30): the site's (install
   * admins; no team), the team's or one member's (team admins). Amounts in dollars; null = none.
   */
  "models.budget.changed": event("any", {
    scope: z.enum(BUDGET_SCOPES),
    userId: id.optional(),
    monthlyUsd: usdAmount.nullable(),
    dailyUsd: usdAmount.nullable(),
    /** Token budgets (named "volume": audit field names never say "token"). */
    monthlyVolume: tokenAmount.nullable().optional(),
    dailyVolume: tokenAmount.nullable().optional(),
    /** The team's default member budget (team scope only). */
    memberDefault: z
      .strictObject({
        monthlyUsd: usdAmount.nullable(),
        dailyUsd: usdAmount.nullable(),
        monthlyVolume: tokenAmount.nullable(),
        dailyVolume: tokenAmount.nullable(),
      })
      .optional(),
    /** Per-user requests per minute (site and team levels only); null = the site's. */
    requestsPerMinute: z.number().int().positive().nullable().optional(),
    removed: z.literal(true).optional(),
  }),
  /**
   * A budget was used up (actor: system): from now on new model calls and new runs are refused at
   * its level and active runs end after their current step (D30). Once per budget and period.
   */
  "models.budget.reached": event("any", {
    scope: z.enum(BUDGET_SCOPES),
    userId: id.optional(),
    period: z.enum(BUDGET_PERIODS),
    periodStart: z.iso.date(),
    /** Dollars or tokens. */
    unit: z.enum(BUDGET_UNITS),
    limit: z.number().nonnegative().max(MAX_BUDGET_TOKENS),
    spent: z.number().nonnegative(),
  }),
} as const satisfies Record<string, AuditEventDef>;
