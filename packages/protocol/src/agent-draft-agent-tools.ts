import { z } from "zod";
import { APPROVAL_MODES, idSchema, uuidSchema } from "./common.js";
import { agentMemorySettingSchema } from "./semantic-memory/governance.js";

/**
 * Agent draft tools (KOBE-1034, Agent builder AGB-5, spec docs/specs/agent-builder.md 5.6, AB-3,
 * AB-4, AB-14): the chat agent works on an agent draft the member may edit, in Kaiju's database
 * (the one copy, AB-2), loaded by the built-in `agent-creator` skill. Additive: an agent without
 * {@link CAPABILITY_AGENT_DRAFT_TOOLS} never registers the tools, and the server refuses the frame
 * from a connection that did not announce it.
 *
 * Every call runs through kaiju-policy `policy.check` first (deny and ask rules apply), then
 * kaiju-tools sends `{op:"agent.draft_tool"}` on fd 4, the agent forwards it as an
 * `agent.draft_tool` frame and relays the server's `agent.draft_tool_result`. The server checks the
 * capability, the run (this member's own active interactive message run: never scheduled, never a
 * builder test chat, Workbench test chat, scenario run, Orbit or skill eval) and the allowed call
 * (same tool, same canonical input, taken once), then acts as the run's member, only on agents that
 * member may edit today (AB-1).
 *
 * What the tools can never do (AB-3, AB-4, spec §7): publish, roll back, restore a version, assign,
 * propose, adopt, transfer, archive, switch owner, confirm or dismiss a widening, start a scenario
 * run or Orbit, or set Dangerous mode. A change that widens tools, connectors, approval mode or
 * memory is never applied: it waits as a pending change the member confirms in the builder.
 *
 * - `read_agent_draft`: the draft at its revision; `include` adds parts; without `agent_id` the
 *   drafts this conversation's agent worked on, and (`setup`) this conversation's setup (5.10).
 * - `edit_agent_draft`: text settings and narrowings applied, widenings filed as pending; without
 *   `agent_id` it starts a personal draft (`interview`) or a proposal the member reviews
 *   (`conversation`, nothing saved). A stale `rev` changes nothing and answers the current draft.
 *   Each agent turn on a draft is one revision.
 * - `edit_agent_scenarios`: the agent's test scenarios, in the turn's revision.
 * - `test_agent_draft`: one prompt in a new builder test chat of the draft (a normal turn).
 * - `dry_run_agent_draft`: one model call, nothing executed: which tools the draft would call for a
 *   request and whether each would be allowed, asked or refused.
 * - `run_agent_scenarios` / `run_agent_orbit`: the cost estimate only (the member clicks Run).
 * - `read_agent_draft_usage`: tool names (never inputs or outputs) the draft's tests called.
 * - `compare_agent_models`: the models the member may choose here, priced per typical turn.
 */

/** `hello.capabilities` entry of an agent that registers the agent draft tools. */
export const CAPABILITY_AGENT_DRAFT_TOOLS = "agent_draft_tools";

export const READ_AGENT_DRAFT_TOOL = "read_agent_draft";
export const EDIT_AGENT_DRAFT_TOOL = "edit_agent_draft";
export const EDIT_AGENT_SCENARIOS_TOOL = "edit_agent_scenarios";
export const TEST_AGENT_DRAFT_TOOL = "test_agent_draft";
export const DRY_RUN_AGENT_DRAFT_TOOL = "dry_run_agent_draft";
export const RUN_AGENT_SCENARIOS_TOOL = "run_agent_scenarios";
export const RUN_AGENT_ORBIT_TOOL = "run_agent_orbit";
export const READ_AGENT_DRAFT_USAGE_TOOL = "read_agent_draft_usage";
export const COMPARE_AGENT_MODELS_TOOL = "compare_agent_models";
export const AGENT_DRAFT_AGENT_TOOLS = [
  READ_AGENT_DRAFT_TOOL,
  EDIT_AGENT_DRAFT_TOOL,
  EDIT_AGENT_SCENARIOS_TOOL,
  TEST_AGENT_DRAFT_TOOL,
  DRY_RUN_AGENT_DRAFT_TOOL,
  RUN_AGENT_SCENARIOS_TOOL,
  RUN_AGENT_ORBIT_TOOL,
  READ_AGENT_DRAFT_USAGE_TOOL,
  COMPARE_AGENT_MODELS_TOOL,
] as const;
export type AgentDraftAgentTool = (typeof AGENT_DRAFT_AGENT_TOOLS)[number];

/** One revision's one-line summary (the database's cap). */
export const AGENT_DRAFT_TOOL_SUMMARY_MAX = 200;
export const AGENT_DRAFT_PROMPT_MAX = 64 * 1024;
export const AGENT_DRAFT_PATCH_EDITS_MAX = 20;
export const AGENT_DRAFT_TEST_PROMPT_MAX = 8000;
/** How long the server waits for a test prompt's reply before answering "still running". */
export const AGENT_DRAFT_TEST_WAIT_MS = 120_000;
export const AGENT_DRY_RUN_REQUEST_MAX = 4000;
export const AGENT_DRY_RUN_TOOLS_MAX = 20;
export const AGENT_SCENARIO_CHANGES_MAX = 25;
export const AGENT_SCENARIO_TITLE_MAX = 200;
export const AGENT_SCENARIO_PROMPT_MAX = 8000;
export const AGENT_SCENARIO_EXPECTED_MAX = 2000;
/**
 * The serialized `result` stays under this, so the kaiju-tools reply line (64 KiB on fd 4) always
 * fits: the server leaves long texts out (and says so) rather than overflow.
 */
export const AGENT_DRAFT_AGENT_RESULT_MAX_BYTES = 48 * 1024;

/**
 * The approval modes a draft tool may name. `dangerous` is accepted by the schema only so the
 * server can refuse it by name (`dangerous_from_chat`, AC1): it is never applied from the chat.
 */
export const AGENT_DRAFT_TOOL_APPROVAL_MODES = [...APPROVAL_MODES, "dangerous"] as const;

const slug = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/, "a lowercase slug");
const shortText = (max: number) => z.string().min(1).max(max);
const nameList = (max: number) => z.array(z.string().min(1).max(256)).max(max);

/**
 * The changes one `edit_agent_draft` makes (at least one key; `null` clears a field). Values are
 * checked again by the server against the agent file schema (`@kaiju/agent-file`).
 */
export const agentDraftChangesSchema = z
  .strictObject({
    name: shortText(80).optional(),
    /** Only when creating a draft (a slug never changes afterwards). */
    slug: slug.optional(),
    role: shortText(300).nullable().optional(),
    description: shortText(1000).nullable().optional(),
    /** An icon name from Kaiju's icon set. */
    icon: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,47}$/, "an icon name")
      .nullable()
      .optional(),
    prompt: z
      .union([
        z.strictObject({ replace: z.string().min(1).max(AGENT_DRAFT_PROMPT_MAX) }),
        z.strictObject({
          patch: z
            .array(
              z.strictObject({
                old_text: z.string().min(1).max(AGENT_DRAFT_PROMPT_MAX),
                new_text: z.string().max(AGENT_DRAFT_PROMPT_MAX),
              }),
            )
            .min(1)
            .max(AGENT_DRAFT_PATCH_EDITS_MAX),
        }),
      ])
      .optional(),
    starters: z.array(shortText(300)).max(8).nullable().optional(),
    model: shortText(128).nullable().optional(),
    skills: z
      .strictObject({ names: nameList(32), exclusive: z.boolean() })
      .nullable()
      .optional(),
    connectors: z
      .union([nameList(32), z.literal("all")])
      .nullable()
      .optional(),
    tools_allow: nameList(100).nullable().optional(),
    tools_deny: nameList(100).nullable().optional(),
    approval_mode: z.enum(AGENT_DRAFT_TOOL_APPROVAL_MODES).nullable().optional(),
    memory: agentMemorySettingSchema.nullable().optional(),
  })
  .refine((c) => Object.keys(c).length > 0, "give at least one change");
export type AgentDraftChanges = z.infer<typeof agentDraftChangesSchema>;

export const AGENT_DRAFT_READ_PARTS = [
  "prompt",
  "capabilities",
  "scenarios",
  "pending",
  "versions",
  "options",
  "setup",
] as const;

export const readAgentDraftInputSchema = z
  .strictObject({
    agent_id: uuidSchema.optional(),
    include: z.array(z.enum(AGENT_DRAFT_READ_PARTS)).max(AGENT_DRAFT_READ_PARTS.length).optional(),
  })
  .refine(
    (v) => v.agent_id === undefined || !(v.include ?? []).includes("setup"),
    "setup is read without agent_id",
  );
export type ReadAgentDraftInput = z.infer<typeof readAgentDraftInputSchema>;

export const editAgentDraftInputSchema = z
  .strictObject({
    agent_id: uuidSchema.optional(),
    /** The revision the changes were made against; required with `agent_id`. */
    rev: z.number().int().positive().optional(),
    summary: z.string().max(AGENT_DRAFT_TOOL_SUMMARY_MAX).optional(),
    /** Only without `agent_id`: an interview creates a draft, a conversation a proposal. */
    source: z.enum(["interview", "conversation"]).optional(),
    changes: agentDraftChangesSchema,
  })
  .refine((v) => v.agent_id === undefined || v.rev !== undefined, "rev is required with agent_id")
  .refine((v) => v.agent_id !== undefined || v.rev === undefined, "rev needs an agent_id")
  .refine((v) => v.agent_id === undefined || v.source === undefined, "source needs no agent_id")
  .refine((v) => v.agent_id === undefined || v.changes.slug === undefined, "slug only on create")
  .refine(
    (v) => v.agent_id !== undefined || v.changes.name !== undefined,
    "a new draft needs a name",
  );
export type EditAgentDraftInput = z.infer<typeof editAgentDraftInputSchema>;

const scenarioTitle = shortText(AGENT_SCENARIO_TITLE_MAX);
const scenarioPrompt = shortText(AGENT_SCENARIO_PROMPT_MAX);
const scenarioExpected = z.string().max(AGENT_SCENARIO_EXPECTED_MAX);
export const agentScenarioChangeSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("create"),
    title: scenarioTitle,
    prompt: scenarioPrompt,
    expected: scenarioExpected.optional(),
  }),
  z.strictObject({
    op: z.literal("replace"),
    scenario_id: uuidSchema,
    title: scenarioTitle.optional(),
    prompt: scenarioPrompt.optional(),
    expected: scenarioExpected.optional(),
  }),
  z.strictObject({ op: z.literal("delete"), scenario_id: uuidSchema }),
]);
export type AgentScenarioChange = z.infer<typeof agentScenarioChangeSchema>;

export const editAgentScenariosInputSchema = z.strictObject({
  agent_id: uuidSchema,
  rev: z.number().int().positive(),
  summary: z.string().max(AGENT_DRAFT_TOOL_SUMMARY_MAX).optional(),
  changes: z.array(agentScenarioChangeSchema).min(1).max(AGENT_SCENARIO_CHANGES_MAX),
});
export type EditAgentScenariosInput = z.infer<typeof editAgentScenariosInputSchema>;

export const testAgentDraftInputSchema = z
  .strictObject({
    agent_id: uuidSchema,
    prompt: z.string().min(1).max(AGENT_DRAFT_TEST_PROMPT_MAX).optional(),
    /** A test started earlier: read its reply instead of starting another. */
    test_run_id: uuidSchema.optional(),
  })
  .refine(
    (v) => (v.prompt === undefined) !== (v.test_run_id === undefined),
    "give prompt or test_run_id",
  );
export type TestAgentDraftInput = z.infer<typeof testAgentDraftInputSchema>;

export const dryRunAgentDraftInputSchema = z.strictObject({
  agent_id: uuidSchema,
  request: z.string().min(1).max(AGENT_DRY_RUN_REQUEST_MAX),
  /** "What if it called…": tools checked as well, whatever the model picks. */
  tools: z.array(z.string().min(1).max(256)).max(AGENT_DRY_RUN_TOOLS_MAX).optional(),
});
export type DryRunAgentDraftInput = z.infer<typeof dryRunAgentDraftInputSchema>;

export const runAgentScenariosInputSchema = z.strictObject({
  agent_id: uuidSchema,
  scenario_ids: z.array(uuidSchema).min(1).max(AGENT_SCENARIO_CHANGES_MAX).optional(),
  compare: z.boolean().optional(),
});
export type RunAgentScenariosInput = z.infer<typeof runAgentScenariosInputSchema>;

export const agentIdOnlyInputSchema = z.strictObject({ agent_id: uuidSchema });

/** The policy check's input schema per tool (server `tool-inputs.ts`). */
export const agentDraftAgentToolInputSchema = {
  [READ_AGENT_DRAFT_TOOL]: readAgentDraftInputSchema,
  [EDIT_AGENT_DRAFT_TOOL]: editAgentDraftInputSchema,
  [EDIT_AGENT_SCENARIOS_TOOL]: editAgentScenariosInputSchema,
  [TEST_AGENT_DRAFT_TOOL]: testAgentDraftInputSchema,
  [DRY_RUN_AGENT_DRAFT_TOOL]: dryRunAgentDraftInputSchema,
  [RUN_AGENT_SCENARIOS_TOOL]: runAgentScenariosInputSchema,
  [RUN_AGENT_ORBIT_TOOL]: agentIdOnlyInputSchema,
  [READ_AGENT_DRAFT_USAGE_TOOL]: agentIdOnlyInputSchema,
  [COMPARE_AGENT_MODELS_TOOL]: agentIdOnlyInputSchema,
} as const;

/**
 * `shape` plus one tool and its own input, for each tool: the call as a frame or a kaiju-tools
 * request carries it (a union, so the input is checked against its tool's schema).
 */
export function withAgentDraftAgentCall<S extends z.ZodRawShape>(shape: S) {
  const call = <T extends AgentDraftAgentTool>(tool: T) =>
    z.strictObject({
      ...shape,
      tool: z.literal(tool),
      input: agentDraftAgentToolInputSchema[tool],
    });
  return z.union([
    call(READ_AGENT_DRAFT_TOOL),
    call(EDIT_AGENT_DRAFT_TOOL),
    call(EDIT_AGENT_SCENARIOS_TOOL),
    call(TEST_AGENT_DRAFT_TOOL),
    call(DRY_RUN_AGENT_DRAFT_TOOL),
    call(RUN_AGENT_SCENARIOS_TOOL),
    call(RUN_AGENT_ORBIT_TOOL),
    call(READ_AGENT_DRAFT_USAGE_TOOL),
    call(COMPARE_AGENT_MODELS_TOOL),
  ]);
}
export const agentDraftAgentCallSchema = withAgentDraftAgentCall({});
export type AgentDraftAgentCall = z.infer<typeof agentDraftAgentCallSchema>;

/** Server answer codes; open on the sandbox side (any `^[a-z][a-z0-9_]{0,63}$` decodes). */
export const AGENT_DRAFT_AGENT_ERROR_CODES = [
  "not_allowed",
  "not_found",
  "forbidden",
  "invalid_input",
  "invalid_agent",
  "patch_failed",
  "dangerous_from_chat",
  "skill_not_saved",
  "quoted_data",
  "archived",
  "agent_turn",
  "limit_reached",
  "rate_limited",
  "unavailable",
  "storage_failed",
] as const;

export const agentDraftAgentErrorSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().max(2000),
});

/**
 * Success answer (frame and kaiju-tools response, flat). `result` is the tool's JSON answer, built
 * by the server and bounded by {@link AGENT_DRAFT_AGENT_RESULT_MAX_BYTES}; the extension fences
 * the draft text in it as untrusted data.
 */
export const agentDraftAgentOkFields = {
  ok: z.literal(true),
  op: z.literal("agent_draft_tool"),
  tool: z.enum(AGENT_DRAFT_AGENT_TOOLS),
  result: z.record(z.string(), z.unknown()),
} as const;
export const agentDraftAgentFailFields = {
  ok: z.literal(false),
  error: agentDraftAgentErrorSchema,
} as const;

/**
 * The server's own record of an `edit_agent_draft` that saved a draft or returned a proposal
 * (KOBE-1035, spec 5.4, 5.10): an `agent.draft_saved` run event the web's cards read (never the
 * tool result the sandbox relays, as `skill.draft_saved`). `created` opens the builder tab beside
 * the chat on the first save; a `proposal` carries the definition the member reviews before
 * **Save draft** (screened for quoted data before it was recorded).
 */
export const AGENT_DRAFT_SAVED_STATUSES = ["created", "updated", "proposal"] as const;
export const agentDraftProposalSchema = z.strictObject({
  slug: slug.optional(),
  frontmatter: z.record(z.string(), z.unknown()),
  prompt: z.string().min(1).max(AGENT_DRAFT_PROMPT_MAX),
  memory: agentMemorySettingSchema.nullable(),
});
export type AgentDraftProposal = z.infer<typeof agentDraftProposalSchema>;
export const agentDraftSavedPayloadSchema = z
  .strictObject({
    tool_call_id: idSchema,
    /** The draft saved; absent for a proposal (nothing was saved). */
    agent_id: uuidSchema.optional(),
    name: z.string().min(1).max(80),
    status: z.enum(AGENT_DRAFT_SAVED_STATUSES),
    proposal: agentDraftProposalSchema.optional(),
  })
  .refine((p) => {
    const proposal = p.status === "proposal";
    return proposal === (p.proposal !== undefined) && proposal === (p.agent_id === undefined);
  }, "a proposal carries its definition and no agent; a saved draft its agent id");
export type AgentDraftSavedPayload = z.infer<typeof agentDraftSavedPayloadSchema>;

/** kaiju-tools request (fd 4); member of `kaijuToolsRequestSchema`. */
export const agentDraftAgentToolsRequestSchema = withAgentDraftAgentCall({
  id: idSchema,
  op: z.literal("agent.draft_tool"),
  tool_call_id: idSchema,
});
export type AgentDraftAgentToolsRequest = z.infer<typeof agentDraftAgentToolsRequestSchema>;

// ------------------------------------------------------------------ AB-11: the agent is told

/** Agents and summaries one `run.start.agent_draft_changes` carries at most. */
export const AGENT_DRAFT_CHANGES_AGENTS_MAX = 10;
export const AGENT_DRAFT_CHANGES_SUMMARIES_MAX = 5;

/**
 * What a note may say changed: the draft fields (`@kaiju/agent-file` `AGENT_DRAFT_FIELDS`, the
 * names `edit_agent_draft` and `read_agent_draft` use) and the test scenarios.
 */
export const AGENT_DRAFT_NOTE_FIELDS = [
  "name",
  "role",
  "description",
  "icon",
  "model",
  "skills",
  "connectors",
  "tools.allow",
  "tools.deny",
  "approval_mode",
  "codemode",
  "starters",
  "prompt",
  "memory",
  "scenarios",
] as const;
export type AgentDraftNoteField = (typeof AGENT_DRAFT_NOTE_FIELDS)[number];

/**
 * What members changed in an agent draft this conversation's agent works on since the agent last
 * read or changed it (KOBE-1045, Agent builder 5.2, AB-11; the skill builder's SB-10 note): the
 * fields they changed and their revisions' one-line summaries, never values. Untrusted text (the
 * name and summaries are the members' own): the agent fences it.
 */
export const agentDraftChangeNoteSchema = z.strictObject({
  agent_id: uuidSchema,
  name: z.string().min(1).max(200),
  /** The draft's revision now. */
  rev: z.number().int().positive(),
  fields: z.array(z.enum(AGENT_DRAFT_NOTE_FIELDS)).max(AGENT_DRAFT_NOTE_FIELDS.length),
  /** The members' revision summaries, oldest first (the newest few). */
  summaries: z
    .array(z.string().max(AGENT_DRAFT_TOOL_SUMMARY_MAX))
    .max(AGENT_DRAFT_CHANGES_SUMMARIES_MAX),
});
export type AgentDraftChangeNote = z.infer<typeof agentDraftChangeNoteSchema>;
