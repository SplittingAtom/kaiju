import { RETENTION_PERIODS, TEAM_ROLES, USAGE_KINDS } from "@kaiju/db";
import {
  REMEMBER_SCOPES,
  contextStarterHideBodySchema,
  contextStarterMemberSchema,
  contextStartersWorkspaceBodySchema,
  contextStartersWorkspaceSchema,
  rememberLimitsSchema,
  smartStarterChipsSchema,
  teamAgentVariableValuesBodySchema,
  teamAgentVariableValuesSchema,
} from "@kaiju/protocol";
import { z } from "zod";
import { teamRuleBodySchema } from "../../../policy/schemas.js";
import { bodySchema as evalSettingsBodySchema } from "../../../routes/team-eval-settings.js";
import { inviteSchema } from "../../../routes/team-invites.js";
import { bodySchema as retentionBodySchema } from "../../../routes/team-retention.js";
import { bodySchema as chatSettingsBodySchema } from "../../../routes/team-settings.js";
import {
  adminStarterBodySchema,
  hiddenBodySchema as smartStarterHiddenBodySchema,
  optOutBodySchema as smartStartersOptOutBodySchema,
  workspaceBodySchema as smartStartersBodySchema,
} from "../../../routes/smart-starters.js";
import { querySchema as usageQuerySchema } from "../../../routes/usage.js";
import { workspaceRailLayoutSchema } from "../../../workspace-rail/layout.js";
import { named, untyped, type CatalogDetail } from "../build.js";
import { arr, bool, dateTime, int, nullable, num, obj, oneOfStrings, str, uuid } from "../json.js";
import { TeamSessions } from "./session-usage.js";
import { usageTotals } from "./team-shared.js";

/**
 * Request and response schemas of the Team catalog area, second half (KOBE-771): eval gate
 * settings, invitations, departed members, tool policy and remembered approvals, retention, chat
 * settings and usage. `untyped(...)` marks answers the routes build without a schema (the fields
 * read from the handler and the store function it calls). The first half is in `team.ts`.
 */

const role = oneOfStrings(...TEAM_ROLES);
const period = oneOfStrings(...RETENTION_PERIODS);

const EvalSettings = untyped("TeamEvalSettings", obj({ enabled: bool, maxAttackSuccessRate: num }));

const argPattern = {
  type: "object",
  additionalProperties: str,
  description: "JSON Pointer into the tool input → glob.",
};

/** What a rule for `save_shared_files` covers (KOBE-1212, protocol `ruleCoversSchema`). */
const ruleCovers = obj({
  what: oneOfStrings("all_folders", "place", "deleted"),
  "id?": uuid,
  "kind?": oneOfStrings("folder", "project"),
  "name?": str,
  "archived?": bool,
});

/** A team rule as `listTeamRules` / `createTeamRule` show it (`StoredRule`, scope `team`). */
const teamRule = obj({
  id: uuid,
  scope: oneOfStrings("team"),
  scope_ref: nullable(uuid),
  effect: oneOfStrings("deny", "ask", "allow"),
  tool_glob: str,
  arg_pattern: nullable(argPattern),
  note: nullable(str),
  created_by: uuid,
  created_at: dateTime,
  expires_at: nullable(dateTime),
  "covers?": ruleCovers,
});
const TeamRuleEnvelope = untyped("TeamPolicyRuleEnvelope", obj({ rule: teamRule }));

/** A remembered approval as `listUserRules` / `listMemberRules` show it (`MemberRuleView`). */
export const rememberedRuleFields = {
  id: uuid,
  user_id: uuid,
  user_name: str,
  tool_glob: str,
  arg_pattern: nullable(argPattern),
  arg_pointers: arr(str),
  remember_scope: oneOfStrings(...REMEMBER_SCOPES),
  "covers?": ruleCovers,
  thread_id: nullable(uuid),
  thread_title: nullable(str),
  run_id: nullable(uuid),
  created_at: dateTime,
  expires_at: nullable(dateTime),
  last_used_at: nullable(dateTime),
  masked: bool,
  applies: bool,
  ended_reason: nullable(str),
};
const rememberedRule = obj(rememberedRuleFields);
const RememberedRules = untyped("RememberedRuleList", obj({ rules: arr(rememberedRule) }));

const TeamRememberLimits = named(
  "TeamRememberLimits",
  z.object({
    site: rememberLimitsSchema,
    team: rememberLimitsSchema,
    effective: rememberLimitsSchema,
  }),
);

const shortening = nullable(obj({ period, effectiveAt: dateTime }));
const TeamRetention = untyped(
  "TeamRetention",
  obj({
    period,
    maximum: period,
    effective: period,
    pending: shortening,
    upcoming: shortening,
    allowed: arr(period),
  }),
);

const TeamChatSettings = untyped("TeamChatSettings", obj({ followups_enabled: bool }));

const SmartStarters = untyped(
  "TeamSmartStarters",
  obj({ enabled: bool, site_allowed: bool, active: bool }),
);
const SmartStartersOptOut = untyped("SmartStartersOptOut", obj({ opted_out: bool }));
/** One starter as the admin's preview shows it (`PreviewStarter`, KOBE-896). */
const smartStarterView = obj({
  id: uuid,
  origin: oneOfStrings("generated", "admin"),
  label: str,
  prompt: str,
  member_count: nullable(int),
  pinned: bool,
  hidden: bool,
  generated_at: nullable(dateTime),
  created_at: dateTime,
});
const SmartStarterView = untyped("SmartStarterView", smartStarterView);
const SmartStartersPreview = untyped(
  "SmartStartersPreview",
  obj({
    settings: obj({ enabled: bool, site_allowed: bool, active: bool }),
    last_refresh: nullable(
      obj({
        trigger: oneOfStrings("nightly", "on_demand"),
        started_at: dateTime,
        finished_at: dateTime,
        ok: bool,
        "reason?": str,
        "starters?": int,
        "resources?": int,
      }),
    ),
    starters: arr(smartStarterView),
    resources: arr(
      obj({
        id: uuid,
        kind: oneOfStrings("project", "project_file", "connector"),
        name: nullable(str),
        detail: nullable(str),
        use_count: int,
        member_count: int,
        last_used_at: dateTime,
      }),
    ),
  }),
);
const SmartStartersRefreshed = untyped(
  "SmartStartersRefreshed",
  obj({ topics: int, starters: int, dropped: int, hidden: int, removed: int, resources: int }),
);

const totals = (extra: Readonly<Record<string, Record<string, unknown>>>) =>
  obj({ ...extra, ...usageTotals });

const TeamUsage = untyped(
  "TeamUsageReport",
  obj({
    range: obj({ from: dateTime, to: dateTime, bucket: oneOfStrings("hour", "day") }),
    totals: totals({}),
    series: arr(totals({ t: dateTime })),
    by_user: arr(totals({ user_id: uuid, name: nullable(str), email: nullable(str) })),
    by_model: arr(totals({ model: str })),
    by_agent: arr(
      totals({
        agent_id: nullable(uuid),
        slug: nullable(str),
        scope: nullable(oneOfStrings("team", "personal", "gallery")),
      }),
    ),
    by_kind: arr(totals({ kind: oneOfStrings(...USAGE_KINDS) })),
    retention_months: nullable(int),
  }),
);

const ruleId = ["404"] as const;

export const teamAdminDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/eval-settings": { response: EvalSettings },
  "put /v1/team/eval-settings": {
    body: named("TeamEvalSettingsBody", evalSettingsBodySchema),
    response: EvalSettings,
  },

  "get /v1/team/invites": {
    response: untyped(
      "TeamInviteList",
      obj({
        invitations: arr(
          obj({
            id: uuid,
            email: str,
            role,
            expiresAt: dateTime,
            invitedBy: obj({ id: uuid, name: str }),
            createdAt: dateTime,
            status: oneOfStrings("pending", "expired"),
          }),
        ),
      }),
    ),
  },
  "post /v1/team/invites": {
    body: named("CreateTeamInviteBody", inviteSchema),
    status: 202,
    response: untyped(
      "TeamInviteSent",
      obj({ invitation: obj({ id: uuid, email: str, role, expiresAt: dateTime }) }),
    ),
    responseDescription:
      "Sent (or renewed); the same answer whether or not the address has an account.",
    errors: ["409", "429"],
  },
  "delete /v1/team/invites/{id}": {
    query: {
      expectedRole: {
        type: "string",
        enum: [...TEAM_ROLES],
        description: "Revoke only while the invitation still offers this role.",
      },
    },
    status: 204,
    errors: ["404", "409"],
  },

  "get /v1/team/sessions": { response: TeamSessions, errors: ["429"] },
  "get /v1/team/offboarded": {
    response: untyped(
      "OffboardedMemberList",
      obj({
        members: arr(
          obj({ userId: uuid, name: nullable(str), retainUntil: dateTime, files: int, bytes: int }),
        ),
      }),
    ),
  },
  "get /v1/team/offboarded/{userId}/export": {
    produces: "application/zip",
    responseDescription: "The departed member's workspace files as a zip attachment.",
    errors: ["404", "503"],
  },

  "get /v1/team/policy/member-rules": { response: RememberedRules },
  "delete /v1/team/policy/member-rules/{id}": { status: 204, errors: ruleId },
  "get /v1/team/policy/my-rules": { response: RememberedRules },
  "delete /v1/team/policy/my-rules/{id}": { status: 204, errors: ruleId },
  "get /v1/team/policy/agent-variable-values": {
    response: named("TeamAgentVariableValues", teamAgentVariableValuesSchema),
  },
  "put /v1/team/policy/agent-variable-values": {
    body: named("TeamAgentVariableValuesBody", teamAgentVariableValuesBodySchema),
    response: named("TeamAgentVariableValues", teamAgentVariableValuesSchema),
  },
  "get /v1/team/policy/remember-limits": { response: TeamRememberLimits },
  "put /v1/team/policy/remember-limits": {
    body: named("TeamRememberLimitsBody", rememberLimitsSchema),
    response: TeamRememberLimits,
    responseDescription:
      "The limits after the change; 400 `limits_above_floor` names the looser fields.",
  },
  "get /v1/team/policy/rules": {
    response: untyped("TeamPolicyRuleList", obj({ rules: arr(teamRule) })),
  },
  "post /v1/team/policy/rules": {
    body: named("TeamPolicyRuleBody", teamRuleBodySchema),
    status: 201,
    response: TeamRuleEnvelope,
    errors: ["409"],
  },
  "delete /v1/team/policy/rules/{id}": { status: 204, errors: ruleId },
  "put /v1/team/policy/rules/{id}": {
    body: named("TeamPolicyRuleBody", teamRuleBodySchema),
    response: TeamRuleEnvelope,
    errors: ["404", "409"],
  },

  "get /v1/team/retention": { response: TeamRetention },
  "put /v1/team/retention": {
    body: named("SetTeamRetentionBody", retentionBodySchema),
    response: TeamRetention,
    errors: ["409"],
  },
  "delete /v1/team/retention/pending": { response: TeamRetention, errors: ["404"] },

  "get /v1/team/settings": { response: TeamChatSettings },
  "put /v1/team/settings": {
    body: named("TeamChatSettingsBody", chatSettingsBodySchema),
    response: TeamChatSettings,
  },

  "get /v1/team/smart-starters": { response: SmartStarters },
  "put /v1/team/smart-starters": {
    body: named("TeamSmartStartersBody", smartStartersBodySchema),
    response: SmartStarters,
    errors: ["409"],
  },
  "get /v1/team/context-starters": {
    response: named("TeamContextStarters", contextStartersWorkspaceSchema),
  },
  "put /v1/team/context-starters": {
    body: named("TeamContextStartersBody", contextStartersWorkspaceBodySchema),
    response: named("TeamContextStarters", contextStartersWorkspaceSchema),
  },
  "get /v1/team/context-starters/hide": {
    response: named("ContextStartersHide", contextStarterMemberSchema),
  },
  "put /v1/team/context-starters/hide": {
    body: named("ContextStartersHideBody", contextStarterHideBodySchema),
    response: named("ContextStartersHide", contextStarterMemberSchema),
  },
  "get /v1/team/workspace-rail": {
    response: named(
      "WorkspaceRailLayoutAnswer",
      z.object({ layout: workspaceRailLayoutSchema.nullable() }),
    ),
  },
  "put /v1/team/workspace-rail": {
    body: named("WorkspaceRailLayout", workspaceRailLayoutSchema),
    response: named(
      "WorkspaceRailLayoutAnswer",
      z.object({ layout: workspaceRailLayoutSchema.nullable() }),
    ),
    errors: ["413"],
  },
  "get /v1/team/smart-starters/chips": {
    response: named("SmartStarterChips", smartStarterChipsSchema),
  },
  "get /v1/team/smart-starters/preview": { response: SmartStartersPreview },
  "post /v1/team/smart-starters/refresh": {
    body: null,
    response: SmartStartersRefreshed,
    errors: ["409", "429", "502", "503"],
  },
  "post /v1/team/smart-starters/starters": {
    body: named("SmartStarterBody", adminStarterBodySchema),
    response: SmartStarterView,
    errors: ["409"],
  },
  "put /v1/team/smart-starters/starters/{id}/hidden": {
    body: named("SmartStarterHiddenBody", smartStarterHiddenBodySchema),
    response: SmartStarterView,
    errors: ["404", "409"],
  },
  "delete /v1/team/smart-starters/starters/{id}": {
    response: SmartStarterView,
    errors: ["404", "409"],
  },
  "get /v1/team/smart-starters/opt-out": { response: SmartStartersOptOut },
  "put /v1/team/smart-starters/opt-out": {
    body: named("SmartStartersOptOutBody", smartStartersOptOutBodySchema),
    response: SmartStartersOptOut,
  },

  "get /v1/team/usage": { query: usageQuerySchema, response: TeamUsage },
};
