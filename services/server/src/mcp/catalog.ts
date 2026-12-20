import { modelVisible } from "../connectors/visibility.js";
import { factMatches, loadSiteCredentialFacts } from "../connectors/site-credential-store.js";
import {
  isOpenWorld,
  parseMcpToolName,
  riskFromAnnotations,
  type ToolAnnotations,
  type ToolDescriptor,
} from "@kaiju/protocol";
import {
  GIT_BUILTIN_CONNECTOR_ID,
  KAIJU_BUILTIN_CONNECTOR_ID,
  and,
  connectorGrants,
  connectors,
  eq,
  parseToolsSnapshot,
  sql,
  teamConnectors,
  withTeam,
  connectorProtocolOf,
  type ConnectorAuthKind,
  type ConnectorProtocol,
  type ConnectorCredentialSource,
  type ConnectorExposureKind,
  type KaijuDb,
  type PinnedTool,
} from "@kaiju/db";
import type { ConnectorStateSource } from "../policy/engine.js";
import type { ConnectorPolicyState } from "../policy/gates.js";
import type { McpToolCatalog } from "../policy/registry.js";
import { loadKaijuBuiltin, loadKaijuSwitches, switchesAllow } from "../kaiju-mcp/access.js";
import { kaijuConnector, kaijuPinnedTools } from "../kaiju-mcp/pinned.js";
import { KAIJU_ADMIN_TOOLS } from "../kaiju-mcp/tools/index.js";
import { gitConnector, gitPinnedTools, loadGitBuiltin } from "../git-tools/pinned.js";

/**
 * Connector state as the MCP proxy core sees it (KOBE-58 minimal model over `connectors` and
 * `team_connectors`). KOBE-59 (registry, pinning, drift) and KOBE-60 (enablement) own the writes;
 * everything here reads, and fails closed: a tool that does not parse in the snapshot does not exist.
 */
export interface TeamConnector {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly authKind: ConnectorAuthKind;
  readonly exposure: ConnectorExposureKind;
  /** Pi tool names enabled under `custom` exposure. */
  readonly enabledTools: readonly string[];
  /** Pinned and drifted tools of the snapshot (drifted ones are never offered or callable). */
  readonly tools: readonly PinnedTool[];
  /** The MCP protocol its server was last seen speaking (KOBE-1012); calls start from it. */
  readonly protocol?: ConnectorProtocol;
}

/** An enabled connector with whose key members call it: their own, or the site's (KOBE-303). */
export interface EnabledConnector extends TeamConnector {
  readonly credentialSource: ConnectorCredentialSource;
  /** KOBE-934: the team's switch for members' Site credentials. */
  readonly memberSiteCredentials?: boolean;
  /** KOBE-934: whether the member it was loaded for has a grant in the team (when asked). */
  readonly memberHasGrant?: boolean;
  /** KOBE-986 (EL-2): the Site switch letting its server ask members for input (default on). */
  readonly elicitationEnabled?: boolean;
}

/**
 * Which credential a call to `c` goes out with (KOBE-449, audited per call; never the key): none,
 * the member's own grant, or the site-wide key. The connector's mode decides, never the member:
 * a `site` connector ignores members' grants, a `member` one ignores a site key left behind.
 */
export function credentialUsed(
  c: Pick<EnabledConnector, "authKind" | "credentialSource">,
): "none" | ConnectorCredentialSource {
  return c.authKind === "none" ? "none" : c.credentialSource;
}

/**
 * The credential an allowed call of `principal` goes out with (KOBE-449, KOBE-934), as the reveal
 * will choose it: for a `member` connector, the member's grant in the team when there is one
 * (read with the connector, {@link loadTeamConnector}), else their Site credential only when the
 * team's switch allows it and one exists for the connector's current URL and auth kind (one read
 * in the member's own transaction, after the team's). No secret is read.
 */
export async function credentialFor(
  db: KaijuDb,
  principal: { readonly teamId: string; readonly userId: string },
  c: Pick<EnabledConnector, "id" | "url" | "authKind" | "credentialSource"> &
    Partial<Pick<EnabledConnector, "memberSiteCredentials" | "memberHasGrant">>,
): Promise<"none" | "member" | "member_site" | "site"> {
  const used = credentialUsed(c);
  if (used !== "member" || c.memberHasGrant !== false || c.memberSiteCredentials !== true) {
    return used;
  }
  const facts = await loadSiteCredentialFacts(db, principal.userId, [c.id]);
  return facts.some((f) => factMatches(f, c)) ? "member_site" : "member";
}

/** The connector as enabled in `teamId`, or undefined (not registered, disabled, not enabled). */
export async function loadTeamConnector(
  db: KaijuDb,
  teamId: string,
  connectorId: string,
  /** KOBE-934: also read whether this member has a grant in the team (same query). */
  userId?: string,
): Promise<EnabledConnector | undefined> {
  const [row] = await withTeam(db, teamId, (tx) =>
    tx
      .select({
        id: connectors.id,
        name: connectors.name,
        url: connectors.url,
        authKind: connectors.authKind,
        credentialSource: connectors.credentialSource,
        status: connectors.status,
        snapshot: connectors.toolsSnapshot,
        protocolEra: connectors.protocolEra,
        protocolVersion: connectors.protocolVersion,
        protocolDiscover: connectors.protocolDiscover,
        elicitationEnabled: connectors.elicitationEnabled,
        exposure: teamConnectors.exposure,
        enabledTools: teamConnectors.enabledTools,
        memberSiteCredentials: teamConnectors.memberSiteCredentials,
        memberHasGrant:
          userId === undefined
            ? sql<null>`NULL`
            : sql<boolean>`EXISTS (SELECT 1 FROM ${connectorGrants}
                WHERE ${connectorGrants.teamId} = ${teamId}
                  AND ${connectorGrants.userId} = ${userId}
                  AND ${connectorGrants.connectorId} = ${connectorId})`,
      })
      .from(teamConnectors)
      .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
      .where(and(eq(teamConnectors.teamId, teamId), eq(teamConnectors.connectorId, connectorId))),
  );
  if (!row || row.status !== "active") return undefined;
  const protocol = connectorProtocolOf(row);
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    authKind: row.authKind,
    credentialSource: row.credentialSource,
    exposure: row.exposure,
    enabledTools: row.enabledTools,
    tools: parseToolsSnapshot(row.snapshot),
    memberSiteCredentials: row.memberSiteCredentials,
    elicitationEnabled: row.elicitationEnabled,
    ...(protocol === undefined ? {} : { protocol }),
    ...(row.memberHasGrant === null ? {} : { memberHasGrant: row.memberHasGrant }),
  };
}

/** The MCP annotation hints the D29 risk rule reads (snapshot annotations may carry a title). */
export function riskAnnotations(tool: PinnedTool): ToolAnnotations {
  const { readOnlyHint, destructiveHint, idempotentHint, openWorldHint } = tool.annotations;
  return {
    ...(readOnlyHint === undefined ? {} : { readOnlyHint }),
    ...(destructiveHint === undefined ? {} : { destructiveHint }),
    ...(idempotentHint === undefined ? {} : { idempotentHint }),
    ...(openWorldHint === undefined ? {} : { openWorldHint }),
  };
}

/** Server-derived descriptor of a pinned tool (D29: risk from the snapshot's annotations). */
export function describePinnedTool(connectorId: string, tool: PinnedTool): ToolDescriptor {
  const annotations = riskAnnotations(tool);
  return {
    name: tool.pi_name,
    source: "mcp",
    connector_id: connectorId,
    risk: riskFromAnnotations(annotations),
    open_world: isOpenWorld(annotations),
    scope: "external",
  };
}

/**
 * Tools a team's agents may see (D27 exposure): pinned only (drifted tools are disabled until
 * re-approved), visible to the model (an app-only tool never reaches Pi, KOBE-435), and
 * `read_only` = `readOnlyHint: true`, `all` = every pinned tool, `custom` = the team's
 * `enabled_tools`. Matches the engine's exposure gate (`policy/gates.ts`).
 */
export function exposedTools(connector: TeamConnector): PinnedTool[] {
  return connector.tools.filter((tool) => {
    if (tool.status !== "pinned" || !modelVisible(tool)) return false;
    if (connector.exposure === "all") return true;
    if (connector.exposure === "read_only") return tool.annotations.readOnlyHint === true;
    return connector.enabledTools.includes(tool.pi_name);
  });
}

/**
 * The policy engine's view of MCP connectors, from Postgres:
 * - `resolve(team, piName)`: the pinned tool whose Pi name it is, in the connector whose Pi server
 *   segment the name starts with (`mcp__<segment>__`; names differing only in `-`/`_` are one
 *   server, unique site-wide). Drifted tools resolve too, so the engine can say `tool_drifted`.
 * - `get(team, connectorId)`: enablement, exposure, custom tools and drifted tools in that team.
 */
export function createDbMcpCatalog(db: KaijuDb): McpToolCatalog & ConnectorStateSource {
  return {
    async resolve(_teamId, toolName) {
      const parsed = parseMcpToolName(toolName);
      if (!parsed) return undefined;
      const [row] = await db
        .select({
          id: connectors.id,
          name: connectors.name,
          snapshot: connectors.toolsSnapshot,
          builtin: connectors.builtin,
        })
        .from(connectors)
        .where(sql`replace(${connectors.name}, '-', '_') = ${parsed.server_segment}`);
      if (!row) return undefined;
      // The built-in Kaiju connector (KOBE-619): its tools come from Kaiju's own catalog.
      // KOBE-762: the built-in git connector's from the git tools' catalog.
      const tools =
        row.builtin === "kaiju"
          ? kaijuPinnedTools(row.name)
          : row.builtin === "git"
            ? gitPinnedTools(row.name)
            : parseToolsSnapshot(row.snapshot);
      const tool = tools.find((t) => t.pi_name === toolName);
      return tool ? describePinnedTool(row.id, tool) : undefined;
    },
    async get(teamId, connectorId): Promise<ConnectorPolicyState | undefined> {
      if (connectorId === GIT_BUILTIN_CONNECTOR_ID) {
        // Enabled while the row exists: no switch of its own; the Site's Git switch and the
        // connections are the git tools' own check (git-tools/access.ts), made with the person.
        const row = await loadGitBuiltin(db);
        if (!row) return undefined;
        return {
          enabled: true,
          exposure: "custom",
          enabled_tools: [...gitConnector(row).enabledTools],
          drifted_tools: [],
        };
      }
      if (connectorId === KAIJU_BUILTIN_CONNECTOR_ID) {
        // Enabled while the site switch is not off; `custom` over what the switches allow (the
        // person's own permission is the Kaiju MCP service's check, which knows the person).
        const row = await loadKaijuBuiltin(db);
        if (!row) return undefined;
        const switches = await loadKaijuSwitches(db, teamId);
        const connector = kaijuConnector(
          row,
          KAIJU_ADMIN_TOOLS.filter((t) => switchesAllow(t, switches)),
        );
        return {
          enabled: true,
          exposure: "custom",
          enabled_tools: [...connector.enabledTools],
          drifted_tools: [],
        };
      }
      const connector = await loadTeamConnector(db, teamId, connectorId);
      if (!connector) return undefined;
      return {
        enabled: true,
        exposure: connector.exposure,
        enabled_tools: [...connector.enabledTools],
        drifted_tools: connector.tools.filter((t) => t.status === "drifted").map((t) => t.pi_name),
      };
    },
  };
}
