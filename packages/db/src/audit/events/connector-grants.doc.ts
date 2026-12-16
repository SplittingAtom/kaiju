import type { AuditEventDoc } from "./fragments.js";
import type { CONNECTOR_GRANTS_EVENTS } from "./connector-grants.js";

/**
 * The docs/audit-log.md rows of the connector-grants area's events (KOBE-815), in name order; the table is
 * generated from these (`pnpm --filter @kaiju/db audit:doc`). Add an event's row here in name order.
 */
export const CONNECTOR_GRANTS_EVENT_DOCS = {
  "mcp.grant.added": {
    fields: "`connectorId`, `name`",
    when: "A user added their own API key for a connector their team enabled (KOBE-108). The key and its hint are never recorded",
  },
  "mcp.grant.refresh_failed": {
    fields: "`connectorId`, `name`, `reason` (`rejected`, `no_refresh_token`, `issuer_changed`)",
    when: "An OAuth token refresh failed for good; the grant was dropped and the user must reconnect (KOBE-110). `issuer_changed`: the connector's server now names another authorization server, so the refresh token was not sent (KOBE-1014). Never records a token",
  },
  "mcp.grant.refused": {
    fields: "`connectorId`, `name`, `reason`",
    when: "A stored OAuth token was not served because it was issued for a different server than the connector's current URL (KOBE-109), or the user is deactivated or no longer a member (`user_inactive`, KOBE-110). Never records the token",
  },
  "mcp.grant.removed": {
    fields:
      "`connectorId`, `name`, `userId`?, `reason`? (member_removed, deactivated, deprovisioned, reactivated, moved_to_site)",
    when: "A user's grant for a connector was removed: by the user (KOBE-108), or dropped by a URL/mode change or the connector's removal (KOBE-454), or because the member left (KOBE-696: removed from the team, deactivated, or deprovisioned by the identity provider; also the offboarding sweep's cleanup, actor system; `reactivated`: keys a failed deactivation step left, deleted on reactivation; `moved_to_site`: an OAuth sign-in the member moved to their Site credential with Use this for all Workspaces, KOBE-934)",
  },
  "mcp.grant.replaced": {
    fields: "`connectorId`, `name`",
    when: "A user replaced their API key for a connector (KOBE-108)",
  },
  "mcp.kobe.team_level_changed": {
    fields: "`from`, `to` (docs, read, read_write)",
    when: "A team admin changed the team's level of the built-in Kaiju connector in Team console › Connectors (KOBE-623); no event when nothing changed",
  },
  "mcp.site_credential.added": {
    fields: "`connectorId`, `name`, `kind` (api_key, oauth), `reason`? (promoted)",
    when: "A member set their own Site credential for a connector, used in every Workspace that enables it (KOBE-934, My connectors); `promoted`: copied from their credential in a Workspace. Site log; never the key, token or hint",
  },
  "mcp.site_credential.removed": {
    fields:
      "`connectorId`, `name`, `userId`?, `reason`? (deactivated, deprovisioned, reactivated, connector_changed, refresh_rejected, no_refresh_token, issuer_changed)",
    when: "A member's Site credential was deleted (KOBE-934): by the member (no reason), or by the system when the account was deactivated or deprovisioned (or reactivated after a failed step), the connector's URL, auth kind or mode changed or it was removed, the OAuth server refused a refresh for good, or the connector's server now names another authorization server (`issuer_changed`, KOBE-1014)",
  },
  "mcp.site_credential.replaced": {
    fields: "`connectorId`, `name`, `kind` (api_key, oauth)",
    when: "A member replaced their Site credential for a connector: a new key, or signed in again (KOBE-934)",
  },
  "mcp.web_search.configured": {
    fields: "`provider`, `enabled`, `keyChanged`",
    when: "A site admin set the web search provider, its switch, or replaced its key (KOBE-113). The key and its hint are never recorded. Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay",
  },
  "mcp.web_search.removed": {
    fields: "`provider`",
    when: "A site admin removed the web search provider and key (KOBE-113). Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay",
  },
  "mcp.web_search.team_changed": {
    fields: "`enabled`",
    when: "A team admin turned web search on or off for the team (KOBE-113). Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay",
  },
} satisfies Record<keyof typeof CONNECTOR_GRANTS_EVENTS, AuditEventDoc>;
