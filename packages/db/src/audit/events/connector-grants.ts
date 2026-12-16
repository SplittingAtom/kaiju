import { z } from "zod";
import { event, id, type AuditEventDef } from "./fragments.js";

export const CONNECTOR_GRANTS_EVENTS = {
  // ── connector grants (KOBE-108): a user's own API key; ids and names only, never the key or its hint ──
  /** A user added their API key for a connector their team enabled. */
  "mcp.grant.added": event("team", { connectorId: id, name: z.string().max(64) }),
  /** A user replaced their API key for a connector. */
  "mcp.grant.replaced": event("team", { connectorId: id, name: z.string().max(64) }),
  /**
   * A user's grant was removed: by the user, by a connector change, or (KOBE-696) because the
   * member left: `userId` and `reason` then say whose and why (removed from the team, deactivated
   * by a Site admin, or deprovisioned by an identity provider; `reactivated`: grants a failed
   * deactivation step left behind, deleted when the person is reactivated; `moved_to_site`: an
   * OAuth sign-in the member moved to their Site credential, KOBE-934).
   */
  "mcp.grant.removed": event("team", {
    connectorId: id,
    name: z.string().max(64),
    userId: id.optional(),
    reason: z
      .enum(["member_removed", "deactivated", "deprovisioned", "reactivated", "moved_to_site"])
      .optional(),
  }),
  /** A stored OAuth token was not served because it was issued for another server (KOBE-109). */
  "mcp.grant.refused": event("team", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.enum(["resource_mismatch", "user_inactive"]),
  }),
  /**
   * An OAuth refresh failed for good (KOBE-110): the grant was dropped and the user must reconnect
   * (`issuer_changed`, KOBE-1014: the connector now names another authorization server).
   */
  "mcp.grant.refresh_failed": event("team", {
    connectorId: id,
    name: z.string().max(64),
    reason: z.enum(["rejected", "no_refresh_token", "issuer_changed"]),
  }),
  // ── Site credentials (KOBE-934): a member's own credential for every Workspace; Site log, ids and
  //    names only, never the key, token or hint ──
  /** A member set their Site credential for a connector (`promoted`: copied from a Workspace's). */
  "mcp.site_credential.added": event("site", {
    connectorId: id,
    name: z.string().max(64),
    kind: z.enum(["api_key", "oauth"]),
    reason: z.enum(["promoted"]).optional(),
  }),
  /** A member replaced their Site credential for a connector (a new key, or signed in again). */
  "mcp.site_credential.replaced": event("site", {
    connectorId: id,
    name: z.string().max(64),
    kind: z.enum(["api_key", "oauth"]),
  }),
  /**
   * A member's Site credential was deleted: by the member (no reason), or (actor: system, `userId`
   * says whose) on deactivation, deprovisioning, reactivation (left by a failed step), a connector
   * change (URL, auth kind, mode, removal), or an OAuth refresh the server refused for good.
   */
  "mcp.site_credential.removed": event("site", {
    connectorId: id,
    name: z.string().max(64),
    userId: id.optional(),
    reason: z
      .enum([
        "deactivated",
        "deprovisioned",
        "reactivated",
        "connector_changed",
        "refresh_rejected",
        "no_refresh_token",
        "issuer_changed",
      ])
      .optional(),
  }),
  // ── web search (KOBE-113): provider and switches only, never the key or its hint ──
  // Retired by KOBE-606 (built-in web search removed; search comes through MCP connectors): none of
  // these is written any more; rows written before it stay and still read.
  /** A site admin set the web search provider, its enabled switch, or replaced its key. */
  "mcp.web_search.configured": event("site", {
    provider: z.enum(["brave", "tavily", "exa"]),
    enabled: z.boolean(),
    keyChanged: z.boolean(),
  }),
  /** A site admin removed the web search provider. */
  "mcp.web_search.removed": event("site", { provider: z.enum(["brave", "tavily", "exa"]) }),
  /** A team admin turned web search on or off for the team. */
  "mcp.web_search.team_changed": event("team", { enabled: z.boolean() }),
  /**
   * A team admin changed the team's level of the built-in Kaiju connector (KOBE-623, spec
   * kobe-admin-mcp §6, KA5): `docs` (docs tools only), `read` or `read_write` (admin tools).
   */
  "mcp.kobe.team_level_changed": event("team", {
    from: z.enum(["docs", "read", "read_write"]),
    to: z.enum(["docs", "read", "read_write"]),
  }),
} as const satisfies Record<string, AuditEventDef>;
