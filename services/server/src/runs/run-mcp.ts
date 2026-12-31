import {
  and,
  connectorGrants,
  connectors,
  eq,
  inArray,
  sql,
  teamConnectors,
  type ConnectorCredentialSource,
  type ConnectorGrantKind,
  type KaijuTx,
  type PinnedTool,
} from "@kaiju/db";
import {
  matchGlob,
  parseConnectorToolExposure,
  runToolExposure,
  type ConnectorToolExposure,
} from "@kaiju/protocol";
import { type RunMcpContext } from "@kaiju/protocol/sandbox-wire";
import { factMatches, type SiteCredentialFact } from "../connectors/site-credential-store.js";
import { parsedSnapshots, type ParsedSnapshots } from "../connectors/parsed-snapshots.js";
import { usableSiteKeyIds } from "../connectors/site-key.js";
import { exposedTools, type TeamConnector } from "../mcp/catalog.js";
import { allowListOffers, hiddenBuiltins } from "../policy/agent-allow.js";
import type { RunResourceFacts } from "./run-mcp-resources.js";

/**
 * Which connectors a run really has (KOBE-111, 62a of KOBE-62). A connector is effective when it is team-exposed (KOBE-104/106), the run's
 * user has a usable grant (an API key, or an OAuth grant whose access token has not expired;
 * KOBE-110 refreshes) or the connector has a usable site-wide key (KOBE-303, KOBE-449), and the
 * agent's tool list allows at least one of its exposed tools. The
 * proxy still re-checks every call (second enforcement point); this decides what Pi is told.
 */

/** A grant as far as "usable" needs it: no sealed bytes are read here. */
export interface GrantFact {
  readonly connectorId: string;
  readonly kind: ConnectorGrantKind;
  readonly expiresAt: Date | null;
  /** KOBE-934: the member's Site credential stands in (no grant in this team); absent: a grant. */
  readonly source?: "member_site";
}

/** The agent's `tools.allow` / `tools.deny` globs (frontmatter), matched against Pi tool names. */
export interface AgentToolGlobs {
  readonly allow?: readonly string[] | undefined;
  readonly deny?: readonly string[] | undefined;
}

/** A team connector with whose key members call it: their own, or the site's (KOBE-303). */
export interface RunConnectorRow extends TeamConnector {
  readonly credentialSource: ConnectorCredentialSource;
  /** KOBE-1067: the Site admin's setting for how its tools reach the model. */
  readonly toolExposure: ConnectorToolExposure;
}

/**
 * Active connectors the team enabled, in the shape the MCP proxy core uses. KOBE-1153: each
 * snapshot's SHA-256 is computed in the same statement, and the snapshot itself is sent only when
 * this server has not parsed that exact content (`parsedSnapshots`): a run start no longer moves
 * and parses every tool of every connector on each send.
 */
export async function loadTeamConnectorRows(
  tx: KaijuTx,
  teamId: string,
  cache: ParsedSnapshots = parsedSnapshots,
): Promise<RunConnectorRow[]> {
  // What Postgres is told we hold, and the only view used for the rows it then leaves out: an
  // eviction or a concurrent newer hash during the query cannot take a parse away from us.
  const pinned = cache.pinned();
  const known = JSON.stringify(
    Object.fromEntries([...pinned.entries()].map(([id, e]) => [id, e.sha256])),
  );
  const res = await tx.execute<ConnectorRowRaw>(sql`
    SELECT x.id, x.name, x.url, x.auth_kind, x.credential_source, x.tool_exposure, x.exposure,
           x.enabled_tools, x.snapshot_sha256, x.held AS snapshot_held,
           CASE WHEN x.held THEN NULL ELSE x.tools_snapshot END AS tools_snapshot
      FROM (SELECT c.id, c.name, c.url, c.auth_kind, c.credential_source, c.tool_exposure,
                   tc.exposure, tc.enabled_tools, c.tools_snapshot, h.sha AS snapshot_sha256,
                   coalesce(h.sha = (${known}::jsonb ->> c.id::text), false) AS held
              FROM team_connectors tc
              JOIN connectors c ON c.id = tc.connector_id
              CROSS JOIN LATERAL (SELECT ${SNAPSHOT_SHA256} AS sha) h
             WHERE tc.team_id = ${teamId} AND c.status = 'active') x`);
  const toolsOf = new Map<string, readonly PinnedTool[]>();
  const missing: string[] = [];
  for (const r of res.rows) {
    if (!r.snapshot_held) {
      toolsOf.set(r.id, cache.parse(r.id, r.snapshot_sha256, r.tools_snapshot));
      continue;
    }
    const held = pinned.get(r.id);
    if (held !== undefined && held.sha256 === r.snapshot_sha256) {
      cache.keep(r.id, held);
      toolsOf.set(r.id, held.tools);
    } else {
      missing.push(r.id);
    }
  }
  // Defensive: a row left out with no parse in hand is read again, never taken as no tools.
  if (missing.length > 0) {
    const again = await tx.execute<{ id: string; sha: string; tools_snapshot: unknown }>(sql`
      SELECT c.id, ${SNAPSHOT_SHA256} AS sha, c.tools_snapshot FROM connectors c
       WHERE c.id IN (${sql.join(
         missing.map((id) => sql`${id}`),
         sql`, `,
       )})`);
    for (const r of again.rows) toolsOf.set(r.id, cache.parse(r.id, r.sha, r.tools_snapshot));
  }
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    url: r.url,
    authKind: r.auth_kind,
    credentialSource: r.credential_source,
    toolExposure: parseConnectorToolExposure(r.tool_exposure),
    exposure: r.exposure,
    enabledTools: r.enabled_tools,
    tools: toolsOf.get(r.id) ?? [],
  }));
}

/** SHA-256 (hex) of `c.tools_snapshot` as stored, the key of `parsedSnapshots`. */
const SNAPSHOT_SHA256 = sql.raw(
  `encode(sha256(convert_to(coalesce(c.tools_snapshot::text, ''), 'UTF8')), 'hex')`,
);

interface ConnectorRowRaw extends Record<string, unknown> {
  id: string;
  name: string;
  url: string;
  auth_kind: RunConnectorRow["authKind"];
  credential_source: ConnectorCredentialSource;
  tool_exposure: string;
  exposure: RunConnectorRow["exposure"];
  enabled_tools: string[];
  snapshot_sha256: string;
  snapshot_held: boolean;
  tools_snapshot: unknown;
}

/** The user's credentials in this team, and the connectors waiting for a team grant (KOBE-934). */
export interface UserCredentialFacts {
  readonly facts: GrantFact[];
  /**
   * Connectors for which the member has a usable Site credential but the team turned
   * `member_site_credentials` off: they need a grant in this team.
   */
  readonly workspaceRequired: ReadonlySet<string>;
}

/**
 * The user's credentials usable in this team (no secret columns are selected), KOBE-934
 * precedence: their grant in the team, else their Site credential when the team's switch allows
 * it and it was set for the connector's current URL and auth kind. `siteFacts` are the member's
 * own, read before (or beside) this team transaction in their own `withUser()` transaction:
 * never through `tx`, and never on a second main-pool connection held under it.
 */
export async function loadUserCredentialFacts(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  siteFacts: readonly SiteCredentialFact[] = [],
): Promise<UserCredentialFacts> {
  const grants: GrantFact[] = await tx
    .select({
      connectorId: connectorGrants.connectorId,
      kind: connectorGrants.kind,
      expiresAt: connectorGrants.expiresAt,
    })
    .from(connectorGrants)
    .where(and(eq(connectorGrants.teamId, teamId), eq(connectorGrants.userId, userId)));
  const granted = new Set(grants.map((g) => g.connectorId));
  const site = siteFacts.filter((f) => !granted.has(f.connectorId));
  const workspaceRequired = new Set<string>();
  if (site.length === 0) return { facts: grants, workspaceRequired };
  const enabled = await tx
    .select({
      id: connectors.id,
      url: connectors.url,
      authKind: connectors.authKind,
      credentialSource: connectors.credentialSource,
      allowed: teamConnectors.memberSiteCredentials,
    })
    .from(teamConnectors)
    .innerJoin(connectors, eq(connectors.id, teamConnectors.connectorId))
    .where(
      and(
        eq(teamConnectors.teamId, teamId),
        inArray(
          teamConnectors.connectorId,
          site.map((f) => f.connectorId),
        ),
      ),
    );
  const byId = new Map(enabled.map((c) => [c.id, c]));
  const facts = [...grants];
  for (const fact of site) {
    const c = byId.get(fact.connectorId);
    if (!c || c.credentialSource !== "member" || !factMatches(fact, c)) continue;
    if (!c.allowed) {
      workspaceRequired.add(c.id);
      continue;
    }
    facts.push({
      connectorId: fact.connectorId,
      kind: fact.kind,
      expiresAt: fact.expiresAt,
      source: "member_site",
    });
  }
  return { facts, workspaceRequired };
}

/** The user's usable credentials in this team ({@link loadUserCredentialFacts}'s facts). */
export async function loadUserGrantFacts(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  siteFacts: readonly SiteCredentialFact[] = [],
): Promise<GrantFact[]> {
  return (await loadUserCredentialFacts(tx, teamId, userId, siteFacts)).facts;
}

/** The `site` connectors of `rows` whose site key is usable now (the proxy's own check). */
export function loadUsableSiteKeys(
  tx: KaijuTx,
  rows: readonly RunConnectorRow[],
): Promise<Set<string>> {
  return usableSiteKeyIds(
    tx,
    rows.filter((r) => r.credentialSource === "site").map((r) => r.id),
  );
}

const NO_SITE_KEYS: ReadonlySet<string> = new Set();

/**
 * Names of the team connectors the user can use right now: `none` needs no credential; a `site`
 * connector needs a usable site key (`siteKeys`, from {@link loadUsableSiteKeys}) and never a
 * member's grant; any other needs the user's own live grant of its kind. A skill eval passes no
 * grants and no site keys (KOBE-325/326).
 */
export function connectedConnectorNames(
  rows: readonly RunConnectorRow[],
  grants: readonly GrantFact[],
  now: Date,
  siteKeys: ReadonlySet<string> = NO_SITE_KEYS,
): string[] {
  const byConnector = new Map(grants.map((g) => [g.connectorId, g]));
  return rows
    .filter((c) => {
      if (c.authKind === "none") return true;
      if (c.credentialSource === "site") return siteKeys.has(c.id);
      const g = byConnector.get(c.id);
      if (g === undefined || g.kind !== c.authKind) return false;
      return g.kind !== "oauth" || g.expiresAt === null || g.expiresAt.getTime() > now.getTime();
    })
    .map((c) => c.name);
}

/** KOBE-776: an empty allow list narrows nothing, as in the engine (`allowListOffers`). */
function allowedByAgent(piName: string, globs: AgentToolGlobs | undefined): boolean {
  if (globs?.deny?.some((g) => matchGlob(g, piName))) return false;
  return allowListOffers(globs?.allow, (g) => matchGlob(g, piName));
}

/** Pi's tool that finds and loads deferred tools (KOBE-1067); the server decides its calls too. */
export const TOOL_SEARCH = "tool_search";

/**
 * Whether the agent is offered a built-in (`tool_search`, `codemode`), by the built-in rule (KOBE-776): its allow list
 * limits built-ins only when it names one, and a deny glob removes it.
 */
export function offersBuiltin(name: string, globs: AgentToolGlobs | undefined): boolean {
  if (globs?.deny?.some((g) => matchGlob(g, name))) return false;
  return !hiddenBuiltins(globs?.allow).includes(name);
}

/** Pi's resource tools (KOBE-1121); built-ins in the registry, decided by the server per call. */
const LIST_RESOURCES = "list_mcp_resources";
const READ_RESOURCE = "read_mcp_resource";
const LIST_RESOURCE_TEMPLATES = "list_mcp_resource_templates";

/**
 * `run.start.mcp` for the resolver's effective connector names: each with the tools the team
 * exposes (pinned, not drifted) that the agent's globs allow. A connector left with no tool is not
 * listed: Pi would only learn of a server it can use nothing from.
 *
 * KOBE-1067: each server's `tool_exposure` from the Site setting and the number of tools this run
 * is offered (`runToolExposure`: `auto` defers above the threshold). `deferred` needs Pi's
 * `tool_search`, so an agent whose tool list leaves it out keeps every connector `direct`.
 *
 * KOBE-1121: a connector in `resources` (resources on for the team, `loadRunResourceFacts`) is
 * marked `resources` when the agent is offered Pi's resource tools, and `resource_templates` when
 * it has approved templates and the agent is offered the template listing; such a connector is
 * listed even with no tool (its resources are reachable under every exposure, spec §4.2).
 */
export function buildRunMcp(
  rows: readonly (TeamConnector & { readonly toolExposure?: ConnectorToolExposure })[],
  effective: readonly string[],
  agentTools: AgentToolGlobs | undefined,
  resources: ReadonlyMap<string, RunResourceFacts> = new Map(),
): RunMcpContext {
  const wanted = new Set(effective);
  const canSearch = offersBuiltin(TOOL_SEARCH, agentTools);
  const canReadResources =
    offersBuiltin(LIST_RESOURCES, agentTools) || offersBuiltin(READ_RESOURCE, agentTools);
  const canListTemplates = offersBuiltin(LIST_RESOURCE_TEMPLATES, agentTools);
  const servers = rows
    .filter((c) => wanted.has(c.name))
    .map((c) => {
      const tools = exposedTools(c)
        .filter((t) => allowedByAgent(t.pi_name, agentTools))
        .map((t) => ({ name: t.name, pi_name: t.pi_name }));
      const exposure = canSearch
        ? runToolExposure(c.toolExposure ?? "auto", tools.length)
        : "direct";
      const facts = canReadResources ? resources.get(c.id) : undefined;
      return {
        name: c.name,
        connector_id: c.id,
        tools,
        ...(exposure === "deferred" ? { tool_exposure: exposure } : {}),
        ...(facts === undefined ? {} : { resources: true as const }),
        ...(facts?.templates === true && canListTemplates
          ? { resource_templates: true as const }
          : {}),
      };
    })
    .filter((s) => s.tools.length > 0 || s.resources === true);
  return { servers };
}
