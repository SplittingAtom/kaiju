import {
  BUILTIN_TOOLS,
  matchGlob,
  type AgentMemorySetting,
  type ApprovalMode,
} from "@kaiju/protocol";
import {
  agentCodemode,
  agentConnectors,
  explicitToolNames,
  isDangerousMode,
  type AgentApprovalMode,
  type AgentFrontmatter,
} from "./schema.js";

/**
 * Widening classifier of the Agent builder (spec docs/specs/agent-builder.md 5.5, AB-3, AB-7).
 * One function decides both whether a chat agent's draft change waits for the member's Confirm
 * (AB-3: "before" is the current draft) and whether a publish needs a fresh Orbit run (AB-7:
 * "before" is the version the publish replaces, or the blank-agent baseline). Pure, so the server,
 * the builder and the publish dialog agree.
 *
 * Per setting the answer is `widened`, `narrowed` or `unchanged`, with the entries, connectors or
 * levels added and removed (the words the builder shows). Skills, model, text and icon never widen.
 * Allowed tools are judged over a universe U (the built-in tools plus the pinned tools of every
 * connector the team enables) under the allow rules of the server's `policy/agent-allow.ts`: an
 * empty list permits all; a non-empty one limits connector tools to those it matches and built-ins
 * only when it names a built-in. Argument shorthands (`bash:ls *`) permit part of a built-in.
 */

/** The settings that can widen, as draft field names. */
export const WIDENING_SETTINGS = [
  "tools.allow",
  "tools.deny",
  "connectors",
  "approval_mode",
  "codemode",
  "memory",
] as const;
export type WideningSetting = (typeof WIDENING_SETTINGS)[number];

export type ChangeDirection = "widened" | "narrowed" | "unchanged";

/** What a change did to one setting. */
export interface SettingChange {
  readonly direction: ChangeDirection;
  /** Entries or connectors added (lists), or the new level (approval mode, memory). */
  readonly added: readonly string[];
  /** Entries or connectors removed (lists), or the old level (approval mode, memory). */
  readonly removed: readonly string[];
  /** Allowed tools only: tools of the universe the change newly permits (in full or in part). */
  readonly granted?: readonly string[];
}

export interface AgentChangeClassification {
  /** Whether any setting widened. */
  readonly widened: boolean;
  readonly settings: Readonly<Record<WideningSetting, SettingChange>>;
}

/** The part of an agent the classifier reads. */
export interface AgentPowerState {
  readonly frontmatter: Pick<
    AgentFrontmatter,
    "tools" | "connectors" | "approval_mode" | "codemode"
  >;
  /** The memory setting (null: as the version in force, which the caller resolves). */
  readonly memory: AgentMemorySetting;
}

export interface AgentChangeUniverse {
  /** Pinned tools (`mcp__<server>__<tool>`) of every connector the team enables. */
  readonly connectorTools: readonly string[];
  /** Built-in tool names; every built-in Kaiju knows when absent. */
  readonly builtinTools?: readonly string[];
  /** The approval mode an agent without one runs in (the team default in force). */
  readonly defaultApprovalMode: ApprovalMode;
}

/** The blank-agent baseline a first publish compares with (5.5). */
export const BLANK_AGENT_POWERS = (defaultApprovalMode: ApprovalMode): AgentPowerState => ({
  frontmatter: { approval_mode: defaultApprovalMode },
  memory: "all",
});

const BUILTIN_NAMES: readonly string[] = Object.keys(BUILTIN_TOOLS).sort();

/** Splits `tool:arg` at the first unescaped colon (as the policy engine does). */
function split(entry: string): { tool: string; arg: string | undefined } {
  const points = [...entry];
  for (let i = 0; i < points.length; i += 1) {
    if (points[i] === "\\") i += 1;
    else if (points[i] === ":")
      return { tool: points.slice(0, i).join(""), arg: points.slice(i + 1).join("") };
  }
  return { tool: entry, arg: undefined };
}

/** Whether a glob has an unescaped wildcard. */
function hasWildcard(glob: string): boolean {
  const points = [...glob];
  for (let i = 0; i < points.length; i += 1) {
    if (points[i] === "\\") i += 1;
    else if (points[i] === "*" || points[i] === "?") return true;
  }
  return false;
}

function namesBuiltin(allow: readonly string[]): boolean {
  return allow.some((entry) => {
    const { tool } = split(entry);
    return tool !== "" && BUILTIN_NAMES.some((name) => matchGlob(tool, name));
  });
}

/** 0: not permitted, 1: only some calls (an argument shorthand), 2: every call. */
type Permission = 0 | 1 | 2;

function permission(allow: readonly string[], name: string, builtin: boolean): Permission {
  if (allow.length === 0) return 2;
  if (builtin && !namesBuiltin(allow)) return 2;
  let level: Permission = 0;
  for (const entry of allow) {
    const { tool, arg } = split(entry);
    if (tool === "" || !matchGlob(tool, name)) continue;
    if (arg === undefined) return 2;
    // A shorthand matches only a built-in's primary argument; on anything else it permits nothing.
    if (builtin && BUILTIN_TOOLS[name]?.primary_arg !== undefined) level = 1;
  }
  return level;
}

/** Whether `existing` permits at least what `candidate` does, judged on their text. */
function covers(existing: string, candidate: string): boolean {
  if (existing === candidate) return true;
  const e = split(existing);
  const c = split(candidate);
  if (e.tool === "" || !matchGlob(e.tool, c.tool)) return false;
  if (e.arg === undefined) return true;
  if (c.arg === undefined) return false;
  return matchGlob(e.arg, c.arg);
}

const listOf = (value: readonly string[] | undefined): readonly string[] => value ?? [];
const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));
const minus = (a: readonly string[], b: readonly string[]) => a.filter((x) => !b.includes(x));

function classifyAllow(
  before: AgentPowerState,
  after: AgentPowerState,
  universe: AgentChangeUniverse,
): SettingChange {
  const b = listOf(before.frontmatter.tools?.allow);
  const a = listOf(after.frontmatter.tools?.allow);
  const added = minus(a, b);
  const removed = minus(b, a);
  if (sameSet(a, b)) return { direction: "unchanged", added: [], removed: [], granted: [] };
  const tools = [
    ...(universe.builtinTools ?? BUILTIN_NAMES).map((name) => ({ name, builtin: true })),
    ...universe.connectorTools.map((name) => ({ name, builtin: false })),
  ];
  const granted = tools
    .filter((t) => permission(a, t.name, t.builtin) > permission(b, t.name, t.builtin))
    .map((t) => t.name);
  const dangerous = isDangerousMode(before.frontmatter) || isDangerousMode(after.frontmatter);
  const widened =
    granted.length > 0 ||
    // Emptying the list lifts every limit.
    (b.length > 0 && a.length === 0) ||
    // Removing the last built-in entry lifts the built-ins' limit.
    (namesBuiltin(b) && a.length > 0 && !namesBuiltin(a)) ||
    // A wildcard or shorthand nothing before covered may match tools U doesn't hold yet.
    (b.length > 0 &&
      added.some(
        (e) => (hasWildcard(e) || split(e).arg !== undefined) && !b.some((x) => covers(x, e)),
      )) ||
    // In Dangerous mode a name listed one by one runs without asking (AC1).
    (dangerous && minus(explicitToolNames(a), explicitToolNames(b)).length > 0);
  return { direction: widened ? "widened" : "narrowed", added, removed, granted };
}

function classifyDeny(before: AgentPowerState, after: AgentPowerState): SettingChange {
  const b = listOf(before.frontmatter.tools?.deny);
  const a = listOf(after.frontmatter.tools?.deny);
  const added = minus(a, b);
  const removed = minus(b, a);
  if (sameSet(a, b)) return { direction: "unchanged", added: [], removed: [] };
  // Removing an entry, or editing one so it matches less: something before refused is let through.
  const widened = b.some((x) => !a.some((y) => covers(y, x)));
  return { direction: widened ? "widened" : "narrowed", added, removed };
}

function classifyConnectors(before: AgentPowerState, after: AgentPowerState): SettingChange {
  const b = agentConnectors(before.frontmatter as AgentFrontmatter);
  const a = agentConnectors(after.frontmatter as AgentFrontmatter);
  const label = (c: { all: boolean; names: readonly string[] }) => (c.all ? ["all"] : c.names);
  const added = minus(label(a), label(b));
  const removed = minus(label(b), label(a));
  if (a.all && b.all) return { direction: "unchanged", added: [], removed: [] };
  if (a.all) return { direction: "widened", added, removed };
  if (b.all) return { direction: "narrowed", added, removed };
  if (sameSet(a.names, b.names)) return { direction: "unchanged", added: [], removed: [] };
  return { direction: minus(a.names, b.names).length > 0 ? "widened" : "narrowed", added, removed };
}

/** Looseness of an approval mode: higher asks less. */
const APPROVAL_LOOSENESS: Readonly<Record<AgentApprovalMode, number>> = {
  "ask-all": 0,
  "ask-on-write": 1,
  auto: 2,
  dangerous: 3,
};
const MEMORY_AMOUNT: Readonly<Record<AgentMemorySetting, number>> = {
  off: 0,
  notes_only: 1,
  all: 2,
};

function byLevel<T extends string>(b: T, a: T, rank: Readonly<Record<T, number>>): SettingChange {
  if (a === b) return { direction: "unchanged", added: [], removed: [] };
  return { direction: rank[a] > rank[b] ? "widened" : "narrowed", added: [a], removed: [b] };
}

/** Off to on widens: model-written scripts run beside the agent's own calls (KOBE-1076). */
const CODEMODE_LEVEL = { off: 0, on: 1 } as const;

/** Classifies the change from `before` to `after`, setting by setting (5.5). */
export function classifyAgentChange(
  before: AgentPowerState,
  after: AgentPowerState,
  universe: AgentChangeUniverse,
): AgentChangeClassification {
  const mode = (s: AgentPowerState): AgentApprovalMode =>
    s.frontmatter.approval_mode ?? universe.defaultApprovalMode;
  const settings: Record<WideningSetting, SettingChange> = {
    "tools.allow": classifyAllow(before, after, universe),
    "tools.deny": classifyDeny(before, after),
    connectors: classifyConnectors(before, after),
    approval_mode: byLevel(mode(before), mode(after), APPROVAL_LOOSENESS),
    codemode: byLevel(
      agentCodemode(before.frontmatter) ? "on" : "off",
      agentCodemode(after.frontmatter) ? "on" : "off",
      CODEMODE_LEVEL,
    ),
    memory: byLevel(before.memory, after.memory, MEMORY_AMOUNT),
  };
  return {
    widened: Object.values(settings).some((s) => s.direction === "widened"),
    settings,
  };
}
