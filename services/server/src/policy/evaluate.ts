import {
  ALWAYS_ASK_TOOLS,
  APPROVAL_TTL_MS,
  isSharedFileTool,
  SAVE_SHARED_FILES_TOOL,
  type JsonObject,
  type PolicyDecision,
  type PolicyInput,
  type PolicyReason,
  type RiskClass,
  type ToolDescriptor,
} from "@kaiju/protocol";
import {
  checkAgentTools,
  checkAvailable,
  checkConnector,
  type ConnectorPolicyState,
} from "./gates.js";
import { allowedByRuleMessage, rememberedRuleAllowed, scopeOf } from "./remember-limits.js";
import { matchingRules, type PolicyRule, type PolicyRuleSet } from "./rules.js";
import { PROMPT_EXEMPT_KAIJU_TOOLS, riskClassPrompts, type PolicySettings } from "./settings.js";
import { stateFolderViews } from "./state-folder-views.js";
import { prepareInput } from "./tool-inputs.js";

/**
 * The D29 pipeline as one pure, synchronous function:
 *
 *   site deny → team deny → site/team ask → risk class → thread approval mode →
 *   user allow rules → prompt
 *
 * - The input is checked first: built-ins against their strict Pi schema, file paths made
 *   canonical (tool-inputs.ts). Rules match the canonical view.
 * - Any deny (site rule, team rule, unavailable tool, agent `tools.deny`/`tools.allow`,
 *   connector enablement, exposure or drift) decides `deny`; all deny reasons are reported.
 * - A matching ask rule (site or team) decides `require_approval`. No allow rule removes it
 *   (decision (a)).
 * - Interactive runs (`ask-on-write`, `ask-all`): mode and risk class decide whether to ask
 *   (`ask-all`: always; `ask-on-write`: `riskClassPrompts`). **Only the user's own allow rules
 *   (approve and remember) lift that prompt** (D29: mode → user allow rules → prompt). Team allow
 *   rules never lift a prompt (D6: team rules only tighten).
 * - A user's allow rule applies only to its own calls: a `thread` rule in its thread, a `run`
 *   rule in its run (KOBE-289; the rule source has already dropped rules whose thread or run is
 *   gone), and only while the team's remember limits still allow it (remember-limits.ts).
 * - `auto` mode and scheduled runs never prompt (D29, D32): read-only tools run; anything else
 *   runs only if allow-listed by a team allow rule (the agent's `tools.allow` only narrows), else
 *   it is denied. **Remembered approvals never apply there** (KOBE-289): nobody watches an
 *   unattended run, so only the team's own allow list does. The ask-on-write sandbox switch plays
 *   no part here.
 *
 * - **Dangerous mode** (AC1, docs/specs/agent-creator.md, approved by Chris 2026-10-22): the
 *   server lists in `agent.dangerous_tools` the tools an admin's published Dangerous agent names
 *   one by one (never a glob or an empty list). Only such a tool, in an interactive (not `auto`)
 *   run, that passed every deny stage, matched no ask rule and would otherwise ask by risk class
 *   or mode, is allowed (reason `dangerous_mode`). Floors win: Kaiju-scoped writes (project memory,
 *   shared project files; U10, D23, D24) keep their prompt, `auto` and scheduled runs keep
 *   their refusals (D29, D32), and the agent's own `tools.deny` is a deny like any other.
 *
 * - **Saving shared files** (KOBE-1212, Shared Folders AP1 to AP3): an allow rule or remembered
 *   approval for `save_shared_files` matches the place's id, never its path; it never lifts "Ask for
 *   every tool", and an allow rule never applies to a schedule.
 *
 * `tool` is the server's own descriptor (registry), never one built from what the sandbox sent.
 */
export interface EvaluationContext {
  readonly input: PolicyInput;
  readonly tool: ToolDescriptor;
  readonly rules: PolicyRuleSet;
  /** Team connector state for MCP tools (undefined: not enabled in this team). */
  readonly connector: ConnectorPolicyState | undefined;
  readonly settings: PolicySettings;
  readonly now: Date;
  /**
   * The names this tool had before a rename (KOBE-826: `mcp__kobe__x` for `mcp__kaiju__x`). Deny
   * and ask rules, and the agent's `tools.deny`, also match against them, so a stored glob that
   * matched the old name (`mcp__kobe*`) keeps denying or asking: a rename never widens a
   * permission. Allow rules, remembered approvals and `tools.allow` never match them. Permanent:
   * stored globs may keep their old form forever.
   */
  readonly previousNames?: readonly string[];
  /**
   * KOBE-1119: for Pi's MCP resource tools, the resource gate's deny reasons (empty: the
   * connector's resources are on and the input passes); undefined: they are not available.
   */
  readonly resourceGate?: readonly PolicyReason[];
}

/** The tool under its current name and every name it had before a rename (deny and ask only). */
function namesOf(ctx: EvaluationContext): ToolDescriptor[] {
  return [ctx.tool, ...(ctx.previousNames ?? []).map((name) => ({ ...ctx.tool, name }))];
}

/**
 * Deny or ask rules matching the tool under any of its names, and its input under either name of
 * the sandbox's folder (KOBE-827, state-folder-views.ts), once each, by id.
 */
function matchingAnyName(
  rules: readonly PolicyRule[],
  effect: "deny" | "ask",
  ctx: Prepared,
): PolicyRule[] {
  const byId = new Map<string, PolicyRule>();
  for (const t of namesOf(ctx)) {
    for (const view of [ctx.view, ...ctx.folderViews]) {
      for (const r of matchingRules(rules, effect, t, view, ctx.now)) byId.set(r.id, r);
    }
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The context plus the prepared (validated, canonical-path) input rules match against. */
interface Prepared extends EvaluationContext {
  readonly view: JsonObject;
  /** The view with the sandbox folder's other name (KOBE-827): deny and ask stages only. */
  readonly folderViews: readonly JsonObject[];
}

const RISK_REASON = {
  read: "risk_read",
  write: "risk_write",
  destructive: "risk_destructive",
} as const satisfies Record<RiskClass, PolicyReason["code"]>;

const RISK_LABEL: Readonly<Record<RiskClass, string>> = {
  read: "reads data",
  write: "changes data",
  destructive: "can change or delete data",
};

function ruleReason(
  rule: PolicyRule,
  code: PolicyReason["code"],
  stage: PolicyReason["stage"],
  message: string,
): PolicyReason {
  return { code, stage, message, rule_id: rule.id };
}

function denyReasons(ctx: Prepared): PolicyReason[] {
  const { tool, rules, view } = ctx;
  return [
    ...matchingAnyName(rules.site, "deny", ctx).map((r) =>
      ruleReason(r, "site_deny_rule", "site_deny", `${tool.name} is blocked by site policy.`),
    ),
    ...matchingAnyName(rules.team, "deny", ctx).map((r) =>
      ruleReason(r, "team_deny_rule", "team_deny", `${tool.name} is blocked by team policy.`),
    ),
    ...checkAvailable(tool, ctx.resourceGate),
    ...checkAgentTools(ctx.input.agent, tool, view, ctx.previousNames, ctx.folderViews),
    ...checkConnector(ctx.input, tool, ctx.connector),
  ];
}

function askReasons(ctx: Prepared): PolicyReason[] {
  const { tool, rules } = ctx;
  return [
    ...matchingAnyName(rules.site, "ask", ctx).map((r) =>
      ruleReason(r, "site_ask_rule", "ask_rule", `Site policy asks before ${tool.name}.`),
    ),
    ...matchingAnyName(rules.team, "ask", ctx).map((r) =>
      ruleReason(r, "team_ask_rule", "ask_rule", `Team policy asks before ${tool.name}.`),
    ),
  ];
}

function riskReason(tool: ToolDescriptor, suffix: string): PolicyReason {
  return {
    code: RISK_REASON[tool.risk],
    stage: "risk_class",
    message: `${tool.name} ${RISK_LABEL[tool.risk]}${suffix}`,
  };
}

/** Why an interactive run would prompt for this call; empty = no prompt. */
function promptReasons(ctx: Prepared): PolicyReason[] {
  const { tool } = ctx;
  if (ctx.input.run.approval_mode === "ask-all") {
    return [
      {
        code: "mode_ask_all",
        stage: "approval_mode",
        message: `This thread asks before every tool call (${tool.name}).`,
      },
    ];
  }
  if (!riskClassPrompts(tool, ctx.view, ctx.settings)) return [];
  return [riskReason(tool, "; this thread asks before writes.")];
}

/** Why nothing prompted: shown on allowed calls. */
function noPromptReason(ctx: Prepared): PolicyReason {
  const { tool } = ctx;
  if (tool.risk === "read") {
    return { code: "risk_read", stage: "risk_class", message: `${tool.name} only reads data.` };
  }
  const where =
    tool.scope === "sandbox"
      ? "runs inside your sandbox, bounded by the sandbox and egress policy"
      : tool.scope === "external"
        ? // The only external write exempt from the prompt: git_create_branch (KOBE-762, G9).
          "creates a branch on the git host, which needs no approval by default"
        : tool.name === "save_skill_draft"
          ? "saves a private draft in your Workbench, which needs no approval"
          : tool.name === "edit_skill_draft"
            ? "changes a private skill draft (each change can be undone), which needs no approval"
            : tool.name === "test_skill_draft"
              ? "runs one test prompt on a private skill draft, which needs no approval"
              : tool.name === "edit_agent_draft" || tool.name === "edit_agent_scenarios"
                ? "changes an agent draft (each change can be undone; wider powers wait for your Confirm), which needs no approval"
                : tool.name === "test_agent_draft"
                  ? "runs one test prompt on an agent draft, which needs no approval"
                  : PROMPT_EXEMPT_KAIJU_TOOLS.has(tool.name)
                    ? "writes a versioned artifact in this conversation, which needs no approval"
                    : "writes your personal memory, which needs no approval and can be undone";
  return { code: RISK_REASON[tool.risk], stage: "risk_class", message: `${tool.name} ${where}.` };
}

/**
 * No allow rule counts for these (KOBE-1211). Such a rule is never loaded either
 * (`allowGlobScoped`); this holds even if one is.
 */
const alwaysAsks = (ctx: Prepared): boolean => ALWAYS_ASK_TOOLS.includes(ctx.tool.name);

/** KOBE-1212: saves files other people use, so the rules that may allow it are narrower. */
const savesShared = (ctx: Prepared): boolean => ctx.tool.name === SAVE_SHARED_FILES_TOOL;

/**
 * A message of the member started this run (AP3). A `user` run may also be one the server started, for
 * a scheduled run's connector task for example. Unknown counts as no.
 */
const fromMember = (ctx: Prepared): boolean =>
  ctx.input.actor.kind === "user" && ctx.input.run.started_by === "member";

const NOT_FROM_MEMBER: PolicyReason = {
  code: "run_not_from_member",
  stage: "prompt",
  message: "No message of yours started this run, so saving shared files always asks here.",
};

/** The member's own remembered approval for this call, if one applies (interactive runs only). */
function userAllow(ctx: Prepared): PolicyReason | undefined {
  if (alwaysAsks(ctx)) return undefined;
  // "Ask for every tool" (the conversation's mode, or the Site's floor) wins over it (AP1).
  if (savesShared(ctx) && ctx.input.run.approval_mode === "ask-all") return undefined;
  if (savesShared(ctx) && !fromMember(ctx)) return undefined;
  const binding = { thread_id: ctx.input.run.thread_id, run_id: ctx.input.run.run_id };
  const [rule] = matchingRules(
    ctx.rules.user,
    "allow",
    ctx.tool,
    ctx.view,
    ctx.now,
    binding,
  ).filter((r) => rememberedRuleAllowed(r, ctx.tool, ctx.rules.remember_limits, ctx.now));
  return (
    rule && ruleReason(rule, "user_allow_rule", "user_allow", allowedByRuleMessage(scopeOf(rule)))
  );
}

/** Allow-listed for auto mode / scheduled runs: a team allow rule only (never a remembered one). */
function allowListed(ctx: Prepared): PolicyReason | undefined {
  if (alwaysAsks(ctx)) return undefined;
  // A schedule never saves on a Workspace's allow rule, whatever its mode (AP3).
  if (savesShared(ctx) && !fromMember(ctx)) return undefined;
  const [team] = matchingRules(ctx.rules.team, "allow", ctx.tool, ctx.view, ctx.now);
  return (
    team &&
    ruleReason(team, "team_allow_rule", "user_allow", "Allow-listed by your team for auto mode.")
  );
}

/** The reason a call is denied instead of asked when nobody may be asked; undefined if interactive. */
export function neverPromptReason(input: PolicyInput): PolicyReason | undefined {
  // For a save, a run that goes back to a schedule is one (KOBE-1212).
  const savesForSchedule =
    input.tool.name === SAVE_SHARED_FILES_TOOL && input.run.started_by === "schedule";
  if (input.actor.kind === "schedule" || savesForSchedule) {
    return {
      code: "scheduled_run_no_prompt",
      stage: "prompt",
      message: "Scheduled runs only run allow-listed and read-only tools; this call was skipped.",
    };
  }
  if (input.run.approval_mode === "auto") {
    return {
      code: "mode_auto_not_allowlisted",
      stage: "approval_mode",
      message: "Auto mode runs only allow-listed and read-only tools; this call was denied.",
    };
  }
  return undefined;
}

function deny(ctx: Prepared, reasons: PolicyReason[]): PolicyDecision {
  return { effect: "deny", risk: ctx.tool.risk, reasons };
}

function ask(ctx: Prepared, reasons: PolicyReason[]): PolicyDecision {
  const expires_at = new Date(ctx.now.getTime() + APPROVAL_TTL_MS).toISOString();
  return { effect: "require_approval", risk: ctx.tool.risk, reasons, expires_at };
}

function allow(ctx: Prepared, reasons: PolicyReason[]): PolicyDecision {
  return { effect: "allow", risk: ctx.tool.risk, reasons };
}

/**
 * An admin's Dangerous agent (AC1): the tool is one the agent names explicitly, in an interactive
 * run, and not Kaiju-scoped (those prompts are floors). Undefined otherwise.
 */
function dangerousAllow(ctx: Prepared): PolicyReason | undefined {
  if (ctx.input.actor.kind !== "user" || ctx.tool.scope === "kaiju") return undefined;
  if (!ctx.input.agent.dangerous_tools.includes(ctx.tool.name)) return undefined;
  return {
    code: "dangerous_mode",
    stage: "approval_mode",
    message: `${ctx.tool.name} ran without asking: this agent is in Dangerous mode, set by an admin.`,
  };
}

/** `auto` / scheduled: never prompt; read-only or allow-listed, else deny. */
function decideUnattended(ctx: Prepared, never: PolicyReason): PolicyDecision {
  if (ctx.tool.risk === "read") return allow(ctx, [noPromptReason(ctx)]);
  const listed = allowListed(ctx);
  if (listed) return allow(ctx, [listed]);
  const why =
    savesShared(ctx) && !fromMember(ctx)
      ? " that other people use; no allow rule covers a run that no message of yours started."
      : " and is not allow-listed.";
  return deny(ctx, [never, riskReason(ctx.tool, why)]);
}

export function evaluatePolicy(ctx: EvaluationContext): PolicyDecision {
  const prepared = prepareInput(ctx.tool, ctx.input.input);
  if (!prepared.ok) {
    return {
      effect: "deny",
      risk: ctx.tool.risk,
      reasons: [{ code: "invalid_input", stage: "site_deny", message: prepared.message }],
    };
  }
  // KOBE-1212: rules see where a shared file call acts as the server found it, by id. The tool's
  // strict input schema has no `place`, so the sandbox can't send one.
  const { place } = ctx.input.context;
  const view: JsonObject =
    place !== undefined && isSharedFileTool(ctx.tool.name)
      ? { ...prepared.view, place: { ...place } }
      : prepared.view;
  const p: Prepared = { ...ctx, view, folderViews: stateFolderViews(view) };

  const denies = denyReasons(p);
  if (denies.length > 0) return deny(p, denies);

  const never = neverPromptReason(p.input);
  const asks = askReasons(p);
  if (asks.length > 0) return never ? deny(p, [never, ...asks]) : ask(p, asks);
  // Unattended refusals are floors: Dangerous never turns them into allow (AC1).
  if (never) return decideUnattended(p, never);

  const prompts = promptReasons(p);
  if (prompts.length === 0) return allow(p, [noPromptReason(p)]);
  if (savesShared(p) && !fromMember(p)) return ask(p, [...prompts, NOT_FROM_MEMBER]);
  const own = userAllow(p);
  if (own) return allow(p, [own, ...prompts]);
  // Only where the call would otherwise ask: calls that run anyway keep their own reason.
  const dangerous = dangerousAllow(p);
  return dangerous ? allow(p, [dangerous, ...prompts]) : ask(p, prompts);
}
