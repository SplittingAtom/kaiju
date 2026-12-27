import { createHmac } from "node:crypto";
import { gatewayProviderName, type ModelProviderKind } from "@kaiju/db";
import type { GatewayLimits, KeySpec, ProviderSpec } from "./bifrost-admin.js";
import { withPreRenameLocal, withPreRenameLocalKey } from "./pre-rename-local.js";

/**
 * What Bifrost should hold, derived from Kaiju's rows (KOBE-40, spec D30). Kaiju is the source of
 * truth and owns the Bifrost instance: anything Bifrost has that is not desired is removed.
 *
 * - One Bifrost provider per Kaiju provider, with one key whose name carries a fingerprint of the
 *   key material (so a changed key or Ollama URL is pushed; Bifrost redacts key values on read).
 * - Hierarchy (D30): customer = the site, Bifrost team = Kaiju team, virtual key = a member in a
 *   team, allowed exactly the team's enabled catalog models (deny-by-default otherwise).
 */
export const SITE_CUSTOMER = "kobe-site";
export const gatewayTeamName = (teamId: string) => `kobe-team-${teamId}`;
export const virtualKeyName = (teamId: string, userId: string) => `kobe-vk-${teamId}-${userId}`;

export interface ProviderInput {
  readonly id: string;
  readonly kind: ModelProviderKind;
  readonly baseUrl: string | null;
  readonly allowPrivateNetwork: boolean;
  /** The opened API key; undefined when none is set (or it could not be opened). */
  readonly apiKey: string | undefined;
  /** KOBE-1068: Bifrost's automatic prompt caching; honoured for Anthropic providers only. */
  readonly promptCacheAutoInject?: boolean | undefined;
}

export interface CatalogInput {
  readonly alias: string;
  readonly providerId: string;
  readonly model: string;
}

export interface TeamInput {
  readonly teamId: string;
  /** Active members (not deactivated). */
  readonly members: readonly string[];
  /** Enabled catalog aliases. */
  readonly aliases: readonly string[];
  /**
   * Per-member requests per minute (KOBE-42: the site's, or the team's lower one); pushed as
   * each member's virtual-key rate limit, Bifrost's site-wide backstop for the shim's limiter.
   */
  readonly requestsPerMinute?: number;
}

/** The virtual-key rate limit for a per-minute request rate. */
export const vkRateLimit = (requestsPerMinute: number): GatewayLimits => ({
  rate_limit: { request_max_limit: requestsPerMinute, request_reset_duration: "1m" },
});

/**
 * Budgets and rate limits per hierarchy level; the sync passes them to Bifrost when it creates or
 * updates the entity. KOBE-42 pushes only the members' request rates (`TeamInput`): dollar
 * budgets are Kaiju's (Bifrost prices calls with its own price list, not the catalog's).
 */
export interface GovernanceLimitsSource {
  customer?(): GatewayLimits | undefined;
  team?(teamId: string): GatewayLimits | undefined;
  virtualKey?(teamId: string, userId: string): GatewayLimits | undefined;
}

export interface DesiredProvider extends ProviderSpec {
  readonly key: KeySpec | undefined;
}

export interface DesiredTeam {
  readonly teamId: string;
  readonly name: string;
  readonly limits: GatewayLimits | undefined;
}

export interface DesiredVirtualKey {
  readonly name: string;
  readonly teamId: string;
  readonly userId: string;
  /** Bifrost provider → allowed models, sorted; empty = no model allowed. */
  readonly models: Readonly<Record<string, readonly string[]>>;
  readonly limits: GatewayLimits | undefined;
}

export interface DesiredState {
  readonly providers: readonly DesiredProvider[];
  readonly customer: { readonly name: string; readonly limits: GatewayLimits | undefined };
  readonly teams: readonly DesiredTeam[];
  readonly virtualKeys: readonly DesiredVirtualKey[];
}

/** Key name `kobe-<provider>-<fingerprint>`: Bifrost requires names unique across providers. */
export function keyName(providerId: string, material: string, fingerprintSecret: string): string {
  const fp = createHmac("sha256", fingerprintSecret).update(material).digest("hex").slice(0, 16);
  return `kobe-${providerId}-${fp}`;
}

function desiredProvider(p: ProviderInput, fingerprintSecret: string): DesiredProvider {
  const name = gatewayProviderName(p.id, p.kind);
  const custom = p.kind === "openai_compatible";
  const baseUrl = p.baseUrl ?? undefined;
  let key: KeySpec | undefined;
  if (p.kind === "ollama") {
    // Bifrost's Ollama keys carry the server URL; the API key is optional (proxied Ollama).
    const value = p.apiKey ?? "";
    key = {
      name: keyName(p.id, `${value}\n${baseUrl ?? ""}`, fingerprintSecret),
      value,
      ...(baseUrl ? { ollamaUrl: baseUrl } : {}),
    };
  } else if (p.apiKey !== undefined) {
    key = { name: keyName(p.id, p.apiKey, fingerprintSecret), value: p.apiKey };
  }
  return {
    name,
    custom,
    keyless: custom && p.apiKey === undefined,
    baseUrl,
    allowPrivateNetwork: p.allowPrivateNetwork,
    promptCacheAutoInject: p.kind === "anthropic" && p.promptCacheAutoInject === true,
    key,
  };
}

export function buildDesiredState(
  input: {
    readonly providers: readonly ProviderInput[];
    readonly catalog: readonly CatalogInput[];
    readonly teams: readonly TeamInput[];
    /**
     * Gateway models every member's key allows besides the team's catalog (KOBE-409: the Site
     * embedding model, `<gateway provider>/<model>`; in no catalog, so in no chat picker). Only
     * models of a provider being pushed count.
     */
    readonly siteModels?: readonly string[];
  },
  fingerprintSecret: string,
  limits: GovernanceLimitsSource = {},
): DesiredState {
  const providers = input.providers.map((p) => desiredProvider(p, fingerprintSecret));
  const providerNames = new Map(
    input.providers.map((p) => [p.id, gatewayProviderName(p.id, p.kind)]),
  );
  const catalog = new Map(input.catalog.map((c) => [c.alias, c]));
  const pushed = new Set(providerNames.values());
  const teams: DesiredTeam[] = [];
  const virtualKeys: DesiredVirtualKey[] = [];
  for (const team of input.teams) {
    teams.push({
      teamId: team.teamId,
      name: gatewayTeamName(team.teamId),
      limits: limits.team?.(team.teamId),
    });
    const models: Record<string, Set<string>> = {};
    for (const alias of team.aliases) {
      const entry = catalog.get(alias);
      const provider = entry && providerNames.get(entry.providerId);
      if (!entry || !provider) continue;
      (models[provider] ??= new Set()).add(entry.model);
    }
    for (const id of input.siteModels ?? []) {
      const slash = id.indexOf("/");
      const provider = id.slice(0, slash);
      if (slash > 0 && pushed.has(provider))
        (models[provider] ??= new Set()).add(id.slice(slash + 1));
    }
    const sorted = Object.fromEntries(
      Object.entries(models)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([p, set]) => [p, [...set].sort()]),
    );
    for (const userId of team.members) {
      virtualKeys.push({
        name: virtualKeyName(team.teamId, userId),
        teamId: team.teamId,
        userId,
        models: sorted,
        limits:
          limits.virtualKey?.(team.teamId, userId) ??
          (team.requestsPerMinute === undefined ? undefined : vkRateLimit(team.requestsPerMinute)),
      });
    }
  }
  // KOBE-828: the in-cluster provider's pre-rename name, for one release (pre-rename-local.ts).
  return {
    providers: withPreRenameLocal(providers),
    customer: { name: SITE_CUSTOMER, limits: limits.customer?.() },
    teams,
    virtualKeys: virtualKeys.map(withPreRenameLocalKey),
  };
}
