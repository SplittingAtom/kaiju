import { z } from "zod";
import { rememberLimitsSchema, siteAgentVariableValuesSchema } from "@kaiju/protocol";
import { policySettingsBodySchema, siteRuleBodySchema } from "../../../../policy/schemas.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

// --- Policy ------------------------------------------------------------------------------------

const policyRule = obj({
  id: uuid,
  scope: oneOfStrings("site"),
  scope_ref: { type: "null" },
  effect: oneOfStrings("deny", "ask"),
  tool_glob: str,
  arg_pattern: nullable({
    type: "object",
    additionalProperties: str,
    description: "JSON Pointer → glob over the tool's arguments.",
  }),
  note: nullable(str),
  created_by: uuid,
  created_at: dateTime,
  expires_at: nullable(dateTime),
});

const PolicyRule = untyped("SitePolicyRuleEnvelope", obj({ rule: policyRule }));

const RuleBody = named("SitePolicyRuleBody", siteRuleBodySchema);

const PolicySettings = untyped("SitePolicySettings", obj({ promptSandboxWrites: bool }));

const RememberLimits = named("SiteRememberLimits", z.object({ limits: rememberLimitsSchema }));

const AgentVariableValues = named("SiteAgentVariableValues", siteAgentVariableValuesSchema);

export const policyDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/policy/agent-variable-values": { response: AgentVariableValues },

  "put /v1/site/policy/agent-variable-values": {
    body: AgentVariableValues,
    response: AgentVariableValues,
  },

  "get /v1/site/policy/remember-limits": { response: RememberLimits },

  "put /v1/site/policy/remember-limits": {
    body: named("SiteRememberLimitsBody", rememberLimitsSchema),
    response: RememberLimits,
  },

  "get /v1/site/policy/rules": {
    response: untyped("SitePolicyRuleList", obj({ rules: arr(policyRule) })),
  },

  "post /v1/site/policy/rules": {
    body: RuleBody,
    status: 201,
    response: PolicyRule,
    errors: ["409"],
  },

  "delete /v1/site/policy/rules/{id}": { status: 204, errors: ["404"] },

  "put /v1/site/policy/rules/{id}": {
    body: RuleBody,
    response: PolicyRule,
    errors: ["404", "409"],
  },

  "get /v1/site/policy/settings": { response: PolicySettings },

  "put /v1/site/policy/settings": {
    body: named("SitePolicySettingsBody", policySettingsBodySchema),
    response: PolicySettings,
  },
};
