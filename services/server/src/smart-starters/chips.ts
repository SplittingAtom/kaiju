import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  SMART_STARTER_CHIP_LABEL_MAX,
  SMART_STARTER_CHIP_PROMPT_MAX,
  SMART_STARTER_CHIPS_MAX,
  type SmartStarterChip,
} from "@kaiju/protocol";
import { exposedTools } from "../mcp/catalog.js";
import { memberProjectIds } from "../projects/access.js";
import {
  loadSiteCredentialFacts,
  type SiteCredentialFact,
} from "../connectors/site-credential-store.js";
import {
  connectedConnectorNames,
  loadTeamConnectorRows,
  loadUsableSiteKeys,
  loadUserGrantFacts,
} from "../runs/run-mcp.js";
import { readWorkspaceSmartStarters } from "./settings.js";

/**
 * The chips one member sees on the new-conversation screen (KOBE-895, spec smart-starters SS-C):
 * nothing unless the Site allows Smart Starters and the Workspace turned them on (SS2); at most
 * {@link SMART_STARTER_CHIPS_MAX} (SSD4): pinned starters first (an admin's own and pinned
 * suggestions, SSD5), then popular requests and popular resources in turn. Hidden suggestions are
 * never served.
 *
 * Resource chips are filtered per request to what this viewer can open now (SS3, privacy rule 4),
 * with the checks the rest of the server uses:
 * - projects and project files: projects the viewer may view (`memberProjectIds`, the set form of
 *   `projectPermissions(...).view`), not archived; a file only while it is still in the project;
 * - connectors: the connectors a run of this viewer would get (`connectedConnectorNames`: enabled
 *   for the Workspace and active, and the viewer's own live grant or a usable site key), with at
 *   least one tool the Workspace exposes; a tool chip only for an exposed tool.
 * The resource table holds no member's own files (only project files), so a personal file never
 * becomes a chip.
 */

/** Candidates read per kind before filtering (well above the 4 shown). */
const CANDIDATES = 24;

type StarterRow = {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly pinned: boolean;
};

type ResourceRow = {
  readonly id: string;
  readonly kind: "project" | "project_file" | "connector";
  readonly project_id: string | null;
  readonly path: string | null;
  readonly connector_id: string | null;
  readonly item: string | null;
  readonly project_name: string | null;
  readonly project_archived: boolean | null;
  readonly file_present: boolean;
};

type Viewer = { readonly teamId: string; readonly userId: string };

/**
 * `text` cut to at most `max` UTF-16 units (what the response schema's zod `.max()` counts),
 * ending in an ellipsis when cut, never splitting a character (KOBE-895 review: an emoji-heavy
 * label within the table's code-point check failed the schema and broke every chip).
 */
export function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  let out = "";
  for (const ch of trimmed) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

const fits = (prompt: string) => prompt.length <= SMART_STARTER_CHIP_PROMPT_MAX;

async function readStarters(tx: KaijuTx, teamId: string): Promise<StarterRow[]> {
  const res = await tx.execute<StarterRow>(sql`
    SELECT id, label, prompt, pinned FROM smart_starters
     WHERE team_id = ${teamId} AND hidden_at IS NULL
     ORDER BY pinned DESC, (origin = 'admin') DESC, member_count DESC NULLS LAST,
              updated_at DESC, id
     LIMIT ${CANDIDATES}`);
  return res.rows;
}

async function readResources(tx: KaijuTx, teamId: string): Promise<ResourceRow[]> {
  const res = await tx.execute<ResourceRow>(sql`
    SELECT r.id, r.kind, r.project_id, r.path, r.connector_id, r.item,
           p.name AS project_name, p.archived_at IS NOT NULL AS project_archived,
           EXISTS (SELECT 1 FROM project_files f
                    WHERE f.team_id = r.team_id AND f.project_id = r.project_id
                      AND f.path = r.path) AS file_present
      FROM smart_starter_resources r
      LEFT JOIN projects p ON p.team_id = r.team_id AND p.id = r.project_id
     WHERE r.team_id = ${teamId}
     ORDER BY r.member_count DESC, r.use_count DESC, r.last_used_at DESC, r.id
     LIMIT ${CANDIDATES}`);
  return res.rows;
}

/** The viewer's usable connectors: id -> name and the upstream names of its exposed tools. */
export async function usableConnectors(
  tx: KaijuTx,
  viewer: Viewer,
  now: Date,
  siteFacts: readonly SiteCredentialFact[],
): Promise<Map<string, { readonly name: string; readonly tools: ReadonlySet<string> }>> {
  const rows = await loadTeamConnectorRows(tx, viewer.teamId);
  if (rows.length === 0) return new Map();
  const grants = await loadUserGrantFacts(tx, viewer.teamId, viewer.userId, siteFacts);
  const siteKeys = await loadUsableSiteKeys(tx, rows);
  const names = new Set(connectedConnectorNames(rows, grants, now, siteKeys));
  const usable = new Map<string, { name: string; tools: ReadonlySet<string> }>();
  for (const row of rows) {
    const tools = new Set(exposedTools(row).map((t) => t.name));
    if (names.has(row.name) && tools.size > 0) usable.set(row.id, { name: row.name, tools });
  }
  return usable;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The chip of a resource row, or null when the viewer cannot open it (or it would not fit). */
function resourceChip(
  r: ResourceRow,
  projects: ReadonlySet<string>,
  connectors: Awaited<ReturnType<typeof usableConnectors>>,
): SmartStarterChip | null {
  let label: string;
  let prompt: string;
  if (r.kind === "project" || r.kind === "project_file") {
    if (r.project_id === null || r.project_name === null) return null;
    if (!projects.has(r.project_id) || r.project_archived === true) return null;
    if (r.kind === "project") {
      label = `Ask about ${r.project_name}`;
      prompt = `Help me with the ${r.project_name} project: `;
    } else {
      if (r.path === null || !r.file_present) return null;
      label = `Review ${baseName(r.path)}`;
      prompt = `Look at ${r.path} in the ${r.project_name} project and `;
    }
  } else {
    const c = r.connector_id === null ? undefined : connectors.get(r.connector_id);
    if (c === undefined) return null;
    if (r.item === null) {
      label = `Ask ${c.name}`;
      prompt = `Using ${c.name}, `;
    } else {
      if (!c.tools.has(r.item)) return null;
      label = `Use ${r.item} from ${c.name}`;
      prompt = `Using ${r.item} from ${c.name}, `;
    }
  }
  if (!fits(prompt)) return null;
  return { id: r.id, kind: r.kind, label: clip(label, SMART_STARTER_CHIP_LABEL_MAX), prompt };
}

/** Pinned first, then requests and resources in turn, at most {@link SMART_STARTER_CHIPS_MAX}. */
export function mixChips(
  starters: readonly (SmartStarterChip & { readonly pinned: boolean })[],
  resources: readonly SmartStarterChip[],
): SmartStarterChip[] {
  const strip = ({ id, kind, label, prompt }: SmartStarterChip): SmartStarterChip => ({
    id,
    kind,
    label,
    prompt,
  });
  const pinned = starters.filter((s) => s.pinned).map(strip);
  const requests = starters.filter((s) => !s.pinned).map(strip);
  const out = pinned.slice(0, SMART_STARTER_CHIPS_MAX);
  for (let i = 0; out.length < SMART_STARTER_CHIPS_MAX; i += 1) {
    const request = requests[i];
    const resource = resources[i];
    if (request === undefined && resource === undefined) break;
    if (request !== undefined) out.push(request);
    if (resource !== undefined && out.length < SMART_STARTER_CHIPS_MAX) out.push(resource);
  }
  return out;
}

/** The viewer's Smart Starter chips in the active Workspace (empty while the feature is off). */
export async function readChips(
  db: KaijuDb,
  viewer: Viewer,
  now: Date = new Date(),
): Promise<SmartStarterChip[]> {
  // KOBE-934: Site credential facts first, in the member's own transaction.
  const siteFacts = await loadSiteCredentialFacts(db, viewer.userId);
  return withTeam(db, viewer.teamId, async (tx) => {
    const settings = await readWorkspaceSmartStarters(tx, viewer.teamId);
    if (!settings.active) return [];
    const starters = (await readStarters(tx, viewer.teamId)).map((s) => ({
      id: s.id,
      kind: "request" as const,
      label: clip(s.label, SMART_STARTER_CHIP_LABEL_MAX),
      prompt: s.prompt,
      pinned: s.pinned,
    }));
    const rows = await readResources(tx, viewer.teamId);
    const needsProjects = rows.some((r) => r.project_id !== null);
    const needsConnectors = rows.some((r) => r.connector_id !== null);
    const projects = new Set(
      needsProjects ? await memberProjectIds(tx, viewer.teamId, viewer.userId) : [],
    );
    const connectors = needsConnectors
      ? await usableConnectors(tx, viewer, now, siteFacts)
      : new Map();
    const resources = rows
      .map((r) => resourceChip(r, projects, connectors))
      .filter((c): c is SmartStarterChip => c !== null);
    return mixChips(starters, resources);
  });
}
