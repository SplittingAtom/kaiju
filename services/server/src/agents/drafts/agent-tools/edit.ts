import type { AgentDraftChanges, EditAgentDraftInput } from "@kaiju/protocol";
import {
  slugFromName,
  validateAgentDefinition,
  type AgentDraftField,
  type AgentDraftState,
  type AgentFileIssue,
} from "@kaiju/agent-file";
import { withTeam } from "@kaiju/db";
import { hitRateLimit } from "../../../rate-limit.js";
import { createAgent, type AgentRecord } from "../../store.js";
import { draftKeyOf } from "../keys.js";
import { listHeld } from "../held.js";
import { stateOf } from "../revisions.js";
import { loadUniverse } from "../universe.js";
import { applyAgentDraftEdit } from "../widening.js";
import { inLocation } from "../../store.js";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  mayCreateDraft,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "./authorize.js";
import { ChangeError, applied, fieldChanges, markTold, unsavedSkills } from "./changes.js";
import { conversationSources, quotesAny } from "./quoted.js";
import { draftSummary } from "./summary.js";

/** Agent edits per member across drafts: generous (a turn may make many), bounded (spec §7). */
export const AGENT_EDIT_RATE = { windowMs: 10 * 60_000, max: 300 } as const;

const DANGEROUS_FROM_CHAT =
  "The Dangerous approval mode is never set from a conversation. Only a team or site admin sets it, in the agent builder.";

/** The refusals every path of `edit_agent_draft` shares, before anything is read or written. */
async function precheck(
  ctx: AgentToolContext,
  changes: AgentDraftChanges,
): Promise<AgentToolOutcome | null> {
  // AC1, AB-3: never from the chat, whatever the agent or the member's role.
  if (changes.approval_mode === "dangerous")
    return refused("dangerous_from_chat", DANGEROUS_FROM_CHAT);
  if (!(await hitRateLimit(ctx.db, `agent-draft-agent-edit:${ctx.userId}`, AGENT_EDIT_RATE)))
    return refused("rate_limited", "Too many draft edits; wait a few minutes.");
  const unsaved = await unsavedSkills(ctx, changes);
  if (unsaved.length > 0)
    return refused(
      "skill_not_saved",
      `${unsaved.join(", ")}: not a saved skill you may use in this Workspace. A skill draft is added to the agent once the member saves a version of it in the skill builder.`,
    );
  return null;
}

const invalid = (issues: readonly AgentFileIssue[]): AgentToolOutcome =>
  refused(
    "invalid_agent",
    `The agent would not be valid: ${issues
      .slice(0, 5)
      .map((i) => (i.path ? `${i.path}: ${i.message}` : i.message))
      .join("; ")}`,
  );

/** The new draft's whole state from `changes` (name and prompt required), validated. */
function newState(
  changes: AgentDraftChanges,
): { ok: true; state: AgentDraftState; fields: Map<AgentDraftField, unknown> } | AgentToolOutcome {
  if (changes.name === undefined || changes.prompt === undefined || !("replace" in changes.prompt))
    return refused(
      "invalid_input",
      "A new draft needs at least changes.name and changes.prompt ({replace: …}).",
    );
  const fields = fieldChanges(changes, "");
  const state = applied({ frontmatter: { name: changes.name }, prompt: "", memory: null }, fields);
  const valid = validateAgentDefinition({ frontmatter: state.frontmatter, prompt: state.prompt });
  if (!valid.ok) return invalid(valid.issues);
  return { ok: true, state, fields };
}

/**
 * A proposal from this conversation (5.10, AB-16): validated and screened for quoted data, then
 * returned for the member to review. Nothing is saved: only the member's **Save draft** creates it.
 */
async function propose(
  ctx: AgentToolContext,
  input: EditAgentDraftInput,
): Promise<AgentToolOutcome> {
  const built = newState(input.changes);
  if (!("state" in built)) return built;
  const fm = built.state.frontmatter;
  const screened = [built.state.prompt, fm.description, fm.role, ...(fm.starters ?? [])].filter(
    (t): t is string => typeof t === "string",
  );
  if (quotesAny(screened, await conversationSources(ctx)))
    return refused(
      "quoted_data",
      "The proposal quotes this conversation's tool results, files or replies. Write the setup in your own words: the member's instructions, skills, connector tools and model only, never data from the conversation.",
    );
  return {
    ok: true,
    result: {
      applied: false,
      status: "proposal",
      proposal: {
        ...(input.changes.slug ? { slug: input.changes.slug } : {}),
        frontmatter: fm,
        prompt: built.state.prompt,
        memory: built.state.memory,
      },
      note: "Nothing was saved. The member reviews this proposal and saves it as a draft (Save draft) or discards it. Widening settings (tools, connectors, approval mode, memory) are theirs to keep or drop.",
    },
  };
}

/** A personal draft from an interview (5.4): created with its name and prompt, then the rest. */
async function create(
  ctx: AgentToolContext,
  input: EditAgentDraftInput,
): Promise<AgentToolOutcome> {
  const built = newState(input.changes);
  if (!("state" in built)) return built;
  const location = { scope: "personal", ownerUserId: ctx.userId } as const;
  const name = input.changes.name as string;
  const made = await createAgent(ctx.db, location, {
    definition: { frontmatter: { name }, prompt: built.state.prompt },
    ...(input.changes.slug ? { slug: input.changes.slug } : {}),
    baseSlug: slugFromName(name),
    ownerUserId: ctx.userId,
    via: "interview",
    runId: ctx.runId,
  });
  if (!made.ok)
    return made.error === "limit_reached"
      ? refused("limit_reached", "You have reached your personal agent limit.")
      : refused("invalid_input", "That slug is taken; choose another or leave it out.");
  const rest = new Map(built.fields);
  rest.delete("name");
  rest.delete("prompt");
  if (rest.size === 0) {
    await markTold(ctx, made.value.id, made.value.revision);
    return edited(ctx, location, made.value, [], [], true);
  }
  return applyEdit(ctx, location, made.value, rest, made.value.revision, input.summary, true);
}

/** Applies `fields` to an existing draft as the agent's change (AGB-1 `applyAgentDraftEdit`). */
async function applyEdit(
  ctx: AgentToolContext,
  location: Parameters<typeof applyAgentDraftEdit>[1],
  agent: AgentRecord,
  fields: ReadonlyMap<AgentDraftField, unknown>,
  rev: number,
  summary: string | undefined,
  created: boolean,
): Promise<AgentToolOutcome> {
  const universe = await withTeam(ctx.db, ctx.teamId, (tx) => loadUniverse(tx, ctx.teamId));
  const out = await applyAgentDraftEdit(ctx.db, location, agent.id, {
    userId: ctx.userId,
    runId: ctx.runId,
    runTeamId: ctx.teamId,
    expectedRevision: rev,
    changes: fields,
    summary: summary ?? (created ? "Started the draft" : "Changed the draft"),
    universe,
  });
  if (!out.ok) {
    switch (out.error) {
      case "stale_revision":
        await markTold(ctx, out.agent.id, out.agent.revision);
        return {
          ok: true,
          result: {
            applied: false,
            status: "stale_revision",
            note: "Someone changed this draft since you read it. Nothing was changed: here is the current draft. Make your change again on it.",
            draft: draftSummary(out.agent, location.scope),
          },
        };
      case "invalid_agent":
        return invalid(out.issues);
      case "dangerous_from_chat":
        return refused("dangerous_from_chat", DANGEROUS_FROM_CHAT);
      case "agent_turn":
        return refused(
          "agent_turn",
          "Another conversation's agent is changing this draft. Try again when its turn ends.",
        );
      case "archived":
        return refused("archived", "This agent is archived. Only the member can unarchive it.");
      default:
        return refused("not_found", AGENT_NOT_FOUND);
    }
  }
  await markTold(ctx, out.agent.id, out.agent.revision);
  return edited(ctx, location, out.agent, out.applied, out.pending, created);
}

async function edited(
  ctx: AgentToolContext,
  location: Parameters<typeof applyAgentDraftEdit>[1],
  agent: AgentRecord,
  appliedFields: readonly AgentDraftField[],
  pending: readonly string[],
  created: boolean,
): Promise<AgentToolOutcome> {
  const held =
    pending.length === 0
      ? []
      : await inLocation(ctx.db, location, (tx) =>
          listHeld(tx, draftKeyOf(location, agent.id), "widening"),
        );
  return {
    ok: true,
    result: {
      applied: true,
      ...(created ? { created: true } : {}),
      agent_id: agent.id,
      rev: agent.revision,
      applied_fields: appliedFields,
      pending: held
        .filter((h) => pending.includes(h.field))
        .map((h) => ({
          setting: h.field,
          added: h.classification?.added ?? [],
          removed: h.classification?.removed ?? [],
        })),
      ...(pending.length > 0
        ? {
            pending_note:
              "These settings widen what the agent may do, so they were not applied: each waits as a pending change the member confirms or dismisses in the builder's Capabilities section. Tell the member to review them.",
          }
        : {}),
      draft: draftSummary(agent, location.scope),
    },
  };
}

/**
 * `edit_agent_draft` (KOBE-1034, spec 5.5, 5.6, 5.10). Without `agent_id`: an interview creates a
 * personal draft, a conversation returns a proposal. With `agent_id`: on a draft the member may
 * edit, at `rev`, text settings and narrowings apply as this turn's revision and widenings wait as
 * pending changes; never Dangerous mode.
 */
export async function editForAgent(
  ctx: AgentToolContext,
  input: EditAgentDraftInput,
): Promise<AgentToolOutcome> {
  const pre = await precheck(ctx, input.changes);
  if (pre) return pre;
  try {
    if (input.agent_id === undefined) {
      if (!mayCreateDraft(ctx))
        return refused("forbidden", "The member's team role doesn't allow personal agents.");
      return input.source === "conversation" ? propose(ctx, input) : create(ctx, input);
    }
    const target = await editableAgent(ctx, input.agent_id);
    if (!target) return refused("not_found", AGENT_NOT_FOUND);
    const { agent, location } = target;
    if (agent.revision !== input.rev) {
      await markTold(ctx, agent.id, agent.revision);
      return {
        ok: true,
        result: {
          applied: false,
          status: "stale_revision",
          note: "Someone changed this draft since you read it. Nothing was changed: here is the current draft. Make your change again on it.",
          draft: draftSummary(agent, location.scope),
        },
      };
    }
    const fields = fieldChanges(input.changes, stateOf(agent).prompt);
    return await applyEdit(ctx, location, agent, fields, input.rev as number, input.summary, false);
  } catch (err) {
    if (err instanceof ChangeError) return refused(err.code, err.message);
    throw err;
  }
}
