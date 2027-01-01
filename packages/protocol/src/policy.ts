import { z } from "zod";
import {
  approvalModeSchema,
  idSchema,
  riskClassSchema,
  runTriggerSchema,
  timestampSchema,
  toolInputSchema,
  uuidSchema,
} from "./common.js";
import { argPatternSchema, globSchema } from "./glob.js";
import { toolDescriptorSchema } from "./tools.js";
import { rememberRuleSchema } from "./remember.js";
import { savePlaceSchema } from "./save-rules.js";

/**
 * Policy decision contract (D29). The policy engine (KOBE-35) decides every tool call; the
 * `kaiju-policy` Pi extension (KOBE-36) asks through the sandbox wire (`policy.check`), the MCP proxy
 * (KOBE-58) asks again before calling upstream, approvals (KOBE-37) resolve `require_approval`,
 * schedules (KOBE-65) run in `auto` mode.
 *
 * Evaluation order (D29):
 *   site deny → team deny → site/team ask → risk class → thread approval mode →
 *   user allow rules → prompt
 * Reading of that order used by this contract (KOBE-35 to confirm): a matching deny rule decides
 * `deny`; a matching ask rule decides `require_approval` (user allow rules cannot remove it); risk
 * class and mode decide whether the call needs asking; a user allow rule can only remove a prompt
 * that comes from risk class or mode; whatever remains is prompted. There is no bypass: no mode,
 * flag, or role skips this pipeline. An admin's Dangerous agent (AC1) is an outcome of it, at the
 * approval-mode stage after every deny and ask rule (`agent.dangerous_tools`, reason
 * `dangerous_mode`). Unknown tools are denied before any of it (tools.ts).
 *
 * Patterns in rules use the glob grammar in glob.ts — never regular expressions.
 */
export const POLICY_EVALUATION_ORDER = [
  "site_deny",
  "team_deny",
  "ask_rule",
  "risk_class",
  "approval_mode",
  "user_allow",
  "prompt",
] as const;
export type PolicyStage = (typeof POLICY_EVALUATION_ORDER)[number];

/**
 * Stage and reason codes recorded before KOBE-256 renamed the "install" scope to "site", with their
 * successors. Stored approvals, run events and notifications keep them, so the schemas below still
 * accept them (a reader treats each as its successor); nothing produces them any more.
 */
export const HISTORICAL_POLICY_NAMES = {
  install_deny: "site_deny",
  install_deny_rule: "site_deny_rule",
  install_ask_rule: "site_ask_rule",
  // KOBE-826 (the built-in connector's rename): the Kaiju admin codes' names before it.
  kobe_admin_write: "kaiju_admin_write",
  kobe_admin_not_allowed: "kaiju_admin_not_allowed",
  kobe_admin_rate_limited: "kaiju_admin_rate_limited",
} as const;
const HISTORICAL_STAGES = ["install_deny"] as const;
const HISTORICAL_REASON_CODES = [
  "install_deny_rule",
  "install_ask_rule",
  "kobe_admin_write",
  "kobe_admin_not_allowed",
  "kobe_admin_rate_limited",
] as const;

/** A stored reason code as today's code (a historical one as its successor). */
export function currentReasonCode(code: string): string {
  return Object.hasOwn(HISTORICAL_POLICY_NAMES, code)
    ? HISTORICAL_POLICY_NAMES[code as keyof typeof HISTORICAL_POLICY_NAMES]
    : code;
}

/**
 * Who is behind a run (`runs/started-by.ts` in the server): the member's own message, a schedule (also
 * through a connector task it started), or something else the server sent.
 */
export const runStartedBySchema = z.enum(["member", "schedule", "server"]);
export type RunStartedBy = z.infer<typeof runStartedBySchema>;

/** The thing being decided. Built by the server from its own state; `tool` from its registry. */
export const policyInputSchema = z
  .strictObject({
    actor: z.strictObject({
      user_id: uuidSchema,
      /** `schedule` for scheduled runs (D32): executes as the user, but never prompts. */
      kind: runTriggerSchema,
    }),
    team_id: uuidSchema,
    agent: z.strictObject({
      /** Null (with `version`) = the site default agent (threads.agent_id is nullable). */
      agent_id: uuidSchema.nullable(),
      version: z.number().int().positive().nullable(),
      /** Agent frontmatter `tools.allow` / `tools.deny` (D19), glob grammar. */
      tools_allow: z.array(z.string()).default([]),
      tools_deny: z.array(z.string()).default([]),
      /**
       * Dangerous mode (AC1, docs/specs/agent-creator.md): the tools the agent names one by one in
       * its `tools.allow` (never a glob), which may run without asking. Empty (the default):
       * Dangerous is off. Set only by the server, from the run's published agent version, under an
       * `auto` site floor, while whoever published it is still an admin. The engine allows such a
       * tool only where an interactive run would otherwise ask by risk class or mode, after every
       * deny stage and every ask rule, and never for a Kaiju-scoped write (reason `dangerous_mode`).
       */
      dangerous_tools: z.array(z.string()).default([]),
    }),
    run: z.strictObject({
      run_id: uuidSchema,
      thread_id: uuidSchema,
      /** Effective mode after intersecting agent, thread and floor (never looser than the floor). */
      approval_mode: approvalModeSchema,
      /**
       * KOBE-1212: who is behind the run, for saving shared files only. Without it no rule lets a
       * save run without asking.
       */
      started_by: runStartedBySchema.optional(),
    }),
    /** Server-derived (tools.ts). Never built from anything the sandbox sent besides the name. */
    tool: toolDescriptorSchema,
    tool_call_id: idSchema,
    /** Set for nested calls (Pi assigns `<parent id>/<n>`; verified Pi 1.0.0). */
    parent_tool_call_id: idSchema.optional(),
    /** Tool input as parsed JSON; the canonical form is `canonicalJson(input)`. */
    input: toolInputSchema,
    context: z.strictObject({
      /** Which enforcement point is asking. The MCP proxy re-checks every MCP call (D27, D29). */
      enforcement_point: z.enum(["sandbox", "mcp_proxy"]),
      project_id: uuidSchema.optional(),
      /** KOBE-1212: where a shared file call acts, as the server found it. Rules see it as `/place`. */
      place: savePlaceSchema.optional(),
      /** MCP connector exposure in the team (D27); required when `tool.source` is `mcp`. */
      connector_exposure: z.enum(["read_only", "all", "custom"]).optional(),
    }),
  })
  .superRefine((value, ctx) => {
    // MCP calls are decided against the team's connector state (D27): both must be present.
    if (value.tool.source !== "mcp") return;
    if (value.tool.connector_id === undefined) {
      ctx.addIssue({ code: "custom", path: ["tool", "connector_id"], message: "required for mcp" });
    }
    if (value.context.connector_exposure === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["context", "connector_exposure"],
        message: "required for mcp",
      });
    }
  });
export type PolicyInput = z.infer<typeof policyInputSchema>;

/**
 * Stable reason codes, one per stage outcome; `message` is shown on cards and in tool errors.
 *
 * Codes for denials decided before the pipeline runs (`unknown_tool`, `invalid_input`,
 * `policy_error`, `run_not_active`, `not_a_member`, `sandbox_policy_unavailable`) carry stage
 * `site_deny`, the first stage: nothing later was evaluated. `team_allow_rule` carries stage
 * `user_allow` (the allow-listing stage), `not_available` stage `team_deny`. Appending codes is
 * backward compatible; consumers must treat an unknown code as a deny/prompt reason by its stage.
 */
export const POLICY_REASON_CODES = [
  "unknown_tool", // not built in and not in a pinned connector snapshot → deny
  "invalid_input", // input fails toolInputSchema (U+0000, __proto__, unsafe integer) → deny
  "site_deny_rule",
  "team_deny_rule",
  "agent_tool_deny",
  "connector_not_enabled",
  "connector_exposure",
  "tool_drifted", // MCP tool changed since pinned; disabled until re-approved (D27)
  "site_ask_rule",
  "team_ask_rule",
  "risk_read",
  "risk_write",
  "risk_destructive",
  "mode_ask_all",
  "mode_ask_on_write",
  "mode_auto_not_allowlisted", // auto: anything not allow-listed is denied, not prompted
  "scheduled_run_no_prompt", // D32: deny-don't-wait
  "eval_run_no_prompt", // KOBE-325: a skill eval's run never asks; a would-ask call is denied
  "eval_run_isolated", // KOBE-325: a skill eval never reads or writes the member's memory or projects
  "user_allow_rule",
  "approval_granted", // a valid signed approval exists for this exact call
  "budget_exhausted", // D30: pending approvals expire at 100 %
  "default_prompt",
  "team_allow_rule", // allow-listed by a team allow rule for auto mode / scheduled runs (D6, D32)
  "not_available", // the tool exists but is not offered in this version (e.g. MCP resource tools)
  "policy_error", // the decision could not be made (internal error, unreadable state) → deny
  "run_not_active", // the run ended (or is not this sandbox's) before the call was decided → deny
  "connector_not_in_run", // KOBE-451: not in the named run's run.start.mcp (off, or not the agent's) → deny
  "dangerous_mode", // AC1 (KOBE-476): an admin's Dangerous agent; allowed without asking (stage approval_mode)
  "not_a_member", // the run's user is deactivated or no longer in the team → deny
  // KOBE-493: Pi write/edit to the run's viewed file: deny (stage site_deny) when the agent can
  // propose_file_edit, else ask (stage ask_rule); in every mode. Never remembered.
  "viewed_file",
  // KOBE-1212: save_shared_files in a run that no message of the member started → ask (stage
  // prompt); nothing remembered counts there.
  "run_not_from_member",
  // KOBE-848: editor_run / editor_read on anything but the run's viewed .py file → deny (stage
  // site_deny), in every mode.
  "editor_file",
  // KOBE-619 (Kaiju MCP, spec kobe-admin-mcp §6): a Kaiju admin write asks in every mode (stage
  // ask_rule), Dangerous and remembered approvals included; never remembered or approved in bulk;
  // denied where nobody can be asked (auto, scheduled, skill eval; stage approval_mode).
  "kaiju_admin_write",
  // KOBE-619: a Kaiju admin tool the person may not use now (permission, team or site switch, or a
  // run that gets docs tools only) → deny (stage team_deny).
  "kaiju_admin_not_allowed",
  // KOBE-619: the person's admin reads per minute or writes per hour are used up → deny.
  "kaiju_admin_rate_limited",
  // KOBE-762 (spec workspace-git G9, G12): a git host tool the connection (level, agents), the
  // member's role or the Site refuses now → deny (stage team_deny), before anyone is asked.
  "git_not_allowed",
  // Sandbox-side deny (kaiju-policy / kaiju-sandbox-agent): no server decision could be obtained
  // (policy channel closed, timed out, extension refused). Never produced by the server.
  "sandbox_policy_unavailable",
  // KOBE-986 (EL-1): a scheduled run's connector asked the member for input during a call, and
  // Kaiju declined it (nobody was there to answer). A skipped action only; never an engine code.
  "elicitation_declined",
  // KOBE-1169 (AU-6): an unattended run's agent asked the member a question (`ask_user`), and
  // Kaiju declined it (nobody was there to answer). A skipped action only; never an engine code.
  "question_declined",
  // KOBE-1032 (Agent builder 5.7): a scenario run never changes anything outside its sandbox, so a
  // connector tool that writes is skipped there even when allow-listed (stage approval_mode).
  "scenario_connector_write",
] as const;
/** A reason code as stored or sent: the current codes plus the historical ones (read only). */
export const policyReasonCodeSchema = z.enum([...POLICY_REASON_CODES, ...HISTORICAL_REASON_CODES]);
/** Includes the historical codes: a reader may meet them in stored data. */
export type PolicyReasonCode = z.infer<typeof policyReasonCodeSchema>;

export const policyReasonSchema = z.strictObject({
  code: policyReasonCodeSchema,
  stage: z.enum([...POLICY_EVALUATION_ORDER, ...HISTORICAL_STAGES]),
  message: z.string().max(1000),
  /** `tool_rules.id` when a rule matched. */
  rule_id: uuidSchema.optional(),
});
export type PolicyReason = z.infer<typeof policyReasonSchema>;

const decisionBase = {
  risk: riskClassSchema,
  /** Most significant reason first. Never empty. */
  reasons: z.array(policyReasonSchema).min(1),
};

export const policyDecisionSchema = z.discriminatedUnion("effect", [
  z.strictObject({ effect: z.literal("allow"), ...decisionBase }),
  z.strictObject({ effect: z.literal("deny"), ...decisionBase }),
  z.strictObject({
    effect: z.literal("require_approval"),
    ...decisionBase,
    /** When the pending approval expires (now + 1 h, D29). */
    expires_at: timestampSchema,
  }),
]);
export type PolicyDecision = z.infer<typeof policyDecisionSchema>;
export type PolicyEffect = PolicyDecision["effect"];

export interface PolicyEngine {
  /**
   * Decide one tool call. Must fail closed (deny) on any internal error. Must never return
   * `require_approval` when `run.approval_mode` is `auto` or `actor.kind` is `schedule`.
   */
  decide(input: PolicyInput): Promise<PolicyDecision>;
}

/** §6.1 `POST /v1/approvals/{id}` body. */
export const approvalResolutionBodySchema = z.strictObject({
  decision: z.enum(["allow", "deny"]),
  remember: rememberRuleSchema.optional(),
});
export type ApprovalResolutionBody = z.infer<typeof approvalResolutionBodySchema>;

/** `approvals.status` (spec §5.4). */
export const approvalStatusSchema = z.enum(["pending", "allowed", "denied", "expired"]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

/**
 * Why an approval left `pending`. When a run ends while an approval is pending (Stop, sandbox lost,
 * budget, run failed), the approval becomes `expired` with that cause and an `approval.resolved`
 * event is written before the run's terminal event.
 */
export const APPROVAL_RESOLUTION_CAUSES = [
  "user", // a human allowed or denied it
  "ttl", // 1 h passed (D29) → expired, run fails
  "run_cancelled",
  "run_interrupted",
  "budget_exhausted",
  "run_failed",
] as const;
export const approvalResolutionCauseSchema = z.enum(APPROVAL_RESOLUTION_CAUSES);
export type ApprovalResolutionCause = z.infer<typeof approvalResolutionCauseSchema>;

/** `tool_rules` row shape (spec §5.4), as the engine reads it. Storage is KOBE-35's (jsonb arg_pattern). */
export const toolRuleSchema = z.strictObject({
  id: uuidSchema,
  scope: z.enum(["site", "team", "user"]),
  scope_ref: uuidSchema,
  effect: z.enum(["deny", "ask", "allow"]),
  tool_glob: globSchema,
  arg_pattern: argPatternSchema.optional(),
  expires_at: timestampSchema.optional(),
});
export type ToolRule = z.infer<typeof toolRuleSchema>;
