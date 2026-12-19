import {
  CONNECTOR_SKILLS_MAX,
  CONNECTOR_SKILL_DECLINE_REASONS,
  CONNECTOR_SKILL_NAME_MAX,
  CONNECTOR_SKILL_URI_MAX,
  CONNECTOR_SKILL_URI_PATTERN,
  checkConnectorSkill,
  proposedFromPin,
  skillDirectoryName,
  type ConnectorProtocol,
  type ConnectorSkillDeclineReason,
  type ConnectorSkillFile,
  type ConnectorSkillPin,
  type ConnectorSkillState,
  type ProposedConnectorSkill,
} from "@kaiju/db";
import type { ProbedSkills } from "./probe.js";

/**
 * Skills over MCP, pin and drift (KOBE-1017, MS-B; spec docs/specs/mcp-skills.md §5.4, §5.5):
 * the refresh lists a connector's skills (when its stored `server/discover` declares the
 * extension) and compares each with what `connector_skills` holds. Pure: the refresh reads and
 * writes the rows under the connector's lock (skill-store.ts).
 *
 * | Live listing                    | Stored                    | Result                                   |
 * | ------------------------------- | ------------------------- | ---------------------------------------- |
 * | same `manifest_hash`            | any                       | unchanged                                |
 * | changed (same `uri`)            | approved                  | `drifted`, live entry in `proposed`      |
 * | changed back to the approved    | drifted                   | `approved` again, no event               |
 * | changed                         | never approved            | `proposed` with the new entry            |
 * | new `uri`                       | none, declined or gone    | `proposed` (not in the Catalog)          |
 * | not pinnable (dynamic, …)       | never approved            | `declined` with the reason               |
 * | not pinnable                    | approved                  | `drifted`, `proposed: {declined}`        |
 * | missing, `skills/get` -32602    | any but gone              | `gone`                                   |
 * | missing otherwise, or truncated | any                       | kept (listings may be partial)           |
 *
 * A rejected manifest (MS-C, `rejected_hash`) is not offered again: listed again, the skill stays
 * (or returns to) `rejected`, and an approved one keeps serving its approved version; a later
 * change of it is offered.
 */

/** Most `skills/get` checks of missing skills one pass makes; the rest wait for the next. */
export const MAX_GONE_CHECKS = 20;

export const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a stored protocol record declares the skills extension (modern era only, §4). */
export function declaresSkills(protocol: ConnectorProtocol | undefined): boolean {
  if (protocol?.era !== "modern" || protocol.discover === undefined) return false;
  const capabilities = protocol.discover.capabilities;
  if (!isObject(capabilities) || !isObject(capabilities.resources)) return false;
  const extensions = capabilities.extensions;
  return isObject(extensions) && isObject(extensions[SKILLS_EXTENSION_ID]);
}

export interface DeclinedSkill {
  readonly uri: string;
  readonly name?: string;
  readonly reason: ConnectorSkillDeclineReason;
}

/** A listing, checked again by Kaiju. `truncated`: partial, so nothing is gone from it. */
export interface LiveSkills {
  readonly pins: readonly ConnectorSkillPin[];
  readonly declined: readonly DeclinedSkill[];
  readonly truncated: boolean;
}

const DECLINE = new Set<string>(CONNECTOR_SKILL_DECLINE_REASONS);

/** The proxy's refusal of one entry (`skills_invalid`), when it names a skill Kaiju can key. */
function declinedOf(raw: unknown): DeclinedSkill | undefined {
  if (!isObject(raw)) return undefined;
  const { uri, name, reason } = raw;
  if (typeof uri !== "string" || uri.length > CONNECTOR_SKILL_URI_MAX) return undefined;
  if (!CONNECTOR_SKILL_URI_PATTERN.test(uri)) return undefined;
  // `duplicate` repeats a URI already listed; anything unknown is malformed.
  if (reason === "duplicate") return undefined;
  const why = typeof reason === "string" && DECLINE.has(reason) ? reason : "invalid";
  return {
    uri,
    reason: why as ConnectorSkillDeclineReason,
    ...(typeof name === "string" && name.length > 0 && name.length <= CONNECTOR_SKILL_NAME_MAX
      ? { name }
      : {}),
  };
}

/** The probe's skills, each entry checked again (`checkConnectorSkill`), capped at MS-7. */
export function liveSkills(probed: ProbedSkills): LiveSkills {
  const pins: ConnectorSkillPin[] = [];
  const declined: DeclinedSkill[] = [];
  const seen = new Set<string>();
  let truncated = probed.truncated;
  for (const raw of probed.entries) {
    const checked = checkConnectorSkill(raw);
    const uri = checked.ok ? checked.pin.uri : checked.uri;
    if (uri === undefined || seen.has(uri)) continue;
    if (pins.length + declined.length >= 2 * CONNECTOR_SKILLS_MAX) {
      truncated = true;
      break;
    }
    seen.add(uri);
    if (checked.ok) pins.push(checked.pin);
    else {
      declined.push({
        uri,
        reason: checked.reason,
        ...(checked.name === undefined ? {} : { name: checked.name }),
      });
    }
  }
  for (const raw of probed.invalid) {
    const d = declinedOf(raw);
    if (d === undefined || seen.has(d.uri)) continue;
    if (declined.length >= CONNECTOR_SKILLS_MAX) {
      truncated = true;
      break;
    }
    seen.add(d.uri);
    declined.push(d);
  }
  return { pins, declined, truncated };
}

/** A `connector_skills` row as the drift sees it. */
export interface StoredSkill {
  readonly uri: string;
  readonly name: string;
  readonly frontmatter: Record<string, unknown>;
  readonly manifest: readonly ConnectorSkillFile[];
  readonly manifestHash: string | null;
  readonly state: ConnectorSkillState;
  readonly proposed?: ProposedConnectorSkill;
  /** Has an approved Catalog version (MS-C). */
  readonly approved: boolean;
  readonly declinedReason?: ConnectorSkillDeclineReason;
  /** The manifest a Site admin rejected (KOBE-1018): not offered again while listed as is. */
  readonly rejectedHash?: string;
}

/** One row to insert or update (by connector and URI). */
export interface SkillWrite {
  readonly uri: string;
  readonly name: string;
  readonly frontmatter: Record<string, unknown>;
  readonly manifest: readonly ConnectorSkillFile[];
  readonly manifestHash: string | null;
  readonly state: ConnectorSkillState;
  readonly proposed: ProposedConnectorSkill | null;
  readonly declinedReason: ConnectorSkillDeclineReason | null;
}

export interface SkillDrift {
  readonly writes: readonly SkillWrite[];
  /** URIs in the listing (their `listed_at` moves on). */
  readonly listed: readonly string[];
  /** Names for the `mcp.connector.drift` event's `skills` field. */
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** Skills Kaiju newly declines (or for a new reason), for `mcp.connector.skill_declined`. */
  readonly declined: readonly DeclinedSkill[];
}

/** A name the table accepts for a declined entry. */
function declinedName(d: DeclinedSkill): string {
  const name = d.name ?? skillDirectoryName(d.uri);
  return name.length === 0 ? "unnamed" : name.slice(0, CONNECTOR_SKILL_NAME_MAX);
}

const keep = (s: StoredSkill): SkillWrite => ({
  uri: s.uri,
  name: s.name,
  frontmatter: s.frontmatter,
  manifest: s.manifest,
  manifestHash: s.manifestHash,
  state: s.state,
  proposed: s.proposed ?? null,
  declinedReason: s.declinedReason ?? null,
});

const proposedRow = (pin: ConnectorSkillPin): SkillWrite => ({
  uri: pin.uri,
  name: pin.name,
  frontmatter: pin.frontmatter,
  manifest: pin.manifest,
  manifestHash: pin.manifestHash,
  state: "proposed",
  proposed: null,
  declinedReason: null,
});

const declinedRow = (d: DeclinedSkill): SkillWrite => ({
  uri: d.uri,
  name: declinedName(d),
  frontmatter: {},
  manifest: [],
  manifestHash: null,
  state: "declined",
  proposed: null,
  declinedReason: d.reason,
});

type Kind = "changed" | "added" | undefined;

/** A listed, pinnable entry against its stored row. */
function forPin(s: StoredSkill | undefined, pin: ConnectorSkillPin): [SkillWrite?, Kind?] {
  if (s === undefined) return [proposedRow(pin), "added"];
  const back = s.state === "gone" || s.state === "declined";
  if (s.approved) {
    if (pin.manifestHash === s.manifestHash) {
      if (s.state === "approved") return [];
      return [{ ...keep(s), state: "approved", proposed: null }, back ? "added" : undefined];
    }
    // The rejected change again (KOBE-1018): the approved version keeps serving, not offered.
    if (pin.manifestHash === s.rejectedHash) {
      if (s.state === "rejected") return [];
      return [
        { ...keep(s), state: "rejected", proposed: null, declinedReason: null },
        back ? "added" : undefined,
      ];
    }
    const live = s.proposed;
    if (s.state === "drifted" && live !== undefined && "manifest_hash" in live) {
      if (live.manifest_hash === pin.manifestHash) return [];
    }
    return [
      { ...keep(s), state: "drifted", proposed: proposedFromPin(pin), declinedReason: null },
      back ? "added" : "changed",
    ];
  }
  if (pin.manifestHash === s.rejectedHash) {
    if (s.state === "rejected" && pin.manifestHash === s.manifestHash) return [];
    return [{ ...proposedRow(pin), state: "rejected" }, back ? "added" : undefined];
  }
  if (back) return [proposedRow(pin), "added"];
  if (pin.manifestHash === s.manifestHash) return [];
  return [proposedRow(pin), "changed"];
}

/** A listed entry Kaiju cannot pin against its stored row; `true`: newly declined. */
function forDeclined(s: StoredSkill | undefined, d: DeclinedSkill): [SkillWrite?, Kind?, boolean?] {
  if (s === undefined) return [declinedRow(d), undefined, true];
  if (s.approved) {
    const live = s.proposed;
    if (s.state === "drifted" && live !== undefined && "declined" in live) {
      if (live.declined === d.reason) return [];
    }
    return [
      { ...keep(s), state: "drifted", proposed: { declined: d.reason }, declinedReason: null },
      s.state === "gone" ? "added" : "changed",
      true,
    ];
  }
  if (s.state === "declined" && s.declinedReason === d.reason) return [];
  return [declinedRow(d), undefined, true];
}

const NO_NAMES = CONNECTOR_SKILLS_MAX;

/**
 * Applies a listing to the stored skills. `gone`: URIs missing from the listing that
 * `skills/get` confirmed unknown to the server; ignored for a truncated listing.
 */
export function applySkillDrift(
  stored: readonly StoredSkill[],
  live: LiveSkills,
  gone: ReadonlySet<string>,
): SkillDrift {
  const byUri = new Map(stored.map((s) => [s.uri, s]));
  const writes: SkillWrite[] = [];
  const listed: string[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const declined: DeclinedSkill[] = [];
  const note = (kind: Kind, name: string) => {
    if (kind === "changed") changed.push(name);
    if (kind === "added") added.push(name);
  };
  for (const pin of live.pins) {
    listed.push(pin.uri);
    const [write, kind] = forPin(byUri.get(pin.uri), pin);
    if (write) writes.push(write);
    note(kind, pin.name);
  }
  for (const d of live.declined) {
    listed.push(d.uri);
    const s = byUri.get(d.uri);
    const [write, kind, isNew] = forDeclined(s, d);
    if (write) writes.push(write);
    note(kind, s?.name ?? declinedName(d));
    if (isNew === true) declined.push(d);
  }
  if (!live.truncated) {
    const present = new Set(listed);
    for (const s of stored) {
      if (present.has(s.uri) || s.state === "gone" || !gone.has(s.uri)) continue;
      writes.push({ ...keep(s), state: "gone", proposed: null, declinedReason: null });
      if (s.state !== "declined" && s.state !== "rejected") removed.push(s.name);
    }
  }
  return {
    writes,
    listed,
    changed: changed.slice(0, NO_NAMES),
    added: added.slice(0, NO_NAMES),
    removed: removed.slice(0, NO_NAMES),
    declined,
  };
}

/**
 * The stored skills missing from a complete listing that a pass may ask `skills/get` about (at
 * most {@link MAX_GONE_CHECKS}); none for a truncated listing.
 */
export function goneCandidates(
  stored: readonly Pick<StoredSkill, "uri" | "state">[],
  live: LiveSkills,
): string[] {
  if (live.truncated) return [];
  const present = new Set([...live.pins.map((p) => p.uri), ...live.declined.map((d) => d.uri)]);
  return stored
    .filter((s) => s.state !== "gone" && !present.has(s.uri))
    .map((s) => s.uri)
    .slice(0, MAX_GONE_CHECKS);
}
