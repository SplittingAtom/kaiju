// Agent markdown file (spec D19, §6.3): pure, dependency-light, usable by the server and the web
// builder alike.
export { parseAgentFile, validateAgentDefinition } from "./parse.js";
export {
  AGENT_APPROVAL_MODES,
  AGENT_FILE_LIMITS,
  ALL_CONNECTORS,
  APPROVAL_MODES,
  FRONTMATTER_KEYS,
  agentConnectors,
  agentFrontmatterSchema,
  agentScenarioSchema,
  kaijuMetadataSchema,
  agentCodemode,
  agentSkills,
  agentWarnings,
  agentApprovalModeSchema,
  DANGEROUS_APPROVAL_MODE,
  explicitToolNames,
  isDangerousMode,
  skillSlugSchema,
  type AgentDefinition,
  type AgentFileIssue,
  type AgentFileResult,
  type AgentApprovalMode,
  type AgentFrontmatter,
  type AgentScenarioInput,
  type ApprovalMode,
} from "./schema.js";
export { serializeAgentFile } from "./serialize.js";
export { AGENT_SLUG_MAX, agentSlugSchema, slugFromName } from "./slug.js";
export { utf8Length } from "./utf8.js";
export {
  BLANK_AGENT_POWERS,
  WIDENING_SETTINGS,
  classifyAgentChange,
  type AgentChangeClassification,
  type AgentChangeUniverse,
  type AgentPowerState,
  type ChangeDirection,
  type SettingChange,
  type WideningSetting,
} from "./classify.js";
export {
  AGENT_DRAFT_FIELDS,
  changedDraftFields,
  draftField,
  draftFieldLabel,
  isWideningField,
  sameFieldValue,
  withDraftField,
  type AgentDraftField,
  type AgentDraftState,
} from "./draft-fields.js";
