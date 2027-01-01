import { createHash } from "node:crypto";
import {
  AGENT_DRAFT_AGENT_TOOLS,
  ARTIFACT_TOOLS,
  ASK_USER_TOOL,
  SHARED_FILE_TOOLS,
  SKILL_DRAFT_AGENT_TOOLS,
  askUserInputSchema,
  canonicalJson,
} from "@kaiju/protocol";

/**
 * The artifact and `share_file` (KOBE-150) tool calls this connection's policy checks allowed (D-3 of KOBE-55). At allow time
 * the SHA-256 of `canonicalJson(input)` is recorded under (run, tool call); `artifact.put` / `file.share`
 * is accepted only for a call recorded here, for the same tool and the same input hash. The first
 * allowed input of a tool call wins: a later allow of the same id with other input does not
 * replace it. Entries stay after use (a repeated `artifact.put` is idempotent in the database) and
 * are bounded; an evicted entry makes a late `artifact.put` fail closed.
 */

export type AllowedVerdict = "ok" | "not_allowed" | "input_mismatch";

/** Tools whose wire frame (`artifact.put`, `file.share`, `memory.put`, ...) is bound to an allowed policy check. */
export const BOUND_TOOLS = [
  ...ARTIFACT_TOOLS,
  "share_file",
  "remember",
  "recall",
  "show_memory_item",
  "commit_project",
  ...SHARED_FILE_TOOLS,
  "save_skill_draft",
  ...SKILL_DRAFT_AGENT_TOOLS,
  ...AGENT_DRAFT_AGENT_TOOLS,
  "propose_file_edit",
  "open_file",
  "run_python",
  "editor_run",
  "editor_read",
  ASK_USER_TOOL,
] as const;
export type BoundToolName = (typeof BOUND_TOOLS)[number];

interface Allowed {
  readonly tool: BoundToolName;
  readonly hash: string;
  used: boolean;
  /** The policy allowed it by a rule, not leaving an approval to the frame handler (KOBE-579). */
  readonly ruleAllowed: boolean;
}

export const ALLOWED_MAX = 4096;

/**
 * Bound tools whose frame only `check`s its allowance (idempotent in the database: artifacts,
 * shared files, memory). Every other bound tool's allowance is single use (`consume`).
 */
const REUSABLE_TOOLS: ReadonlySet<string> = new Set<string>([
  ...ARTIFACT_TOOLS,
  "share_file",
  "remember",
  "recall",
  "show_memory_item",
  // KOBE-1169: `ask.create` is idempotent on run and tool call (a re-sent one finds its row).
  ASK_USER_TOOL,
]);

/**
 * Whether a tool's allowance is single use (KOBE-1094): its policy check is recorded durably per
 * (run, tool call id), so the call stays used after this cache evicts it or the sandbox reconnects.
 * By exclusion, so a new bound tool is single use until it is listed as reusable.
 */
export function isSingleUseTool(tool: string): boolean {
  return isArtifactTool(tool) && !REUSABLE_TOOLS.has(tool);
}

export function isArtifactTool(tool: string): tool is BoundToolName {
  return (BOUND_TOOLS as readonly string[]).includes(tool);
}

/** SHA-256 (hex) of the canonical JSON of `input`, or undefined when it has no canonical form. */
export function inputHash(input: unknown): string | undefined {
  try {
    return createHash("sha256").update(canonicalJson(input), "utf8").digest("hex");
  } catch {
    return undefined;
  }
}

/**
 * The input as the tool's frame carries it once decoded. `ask.create`'s input is decoded with the
 * tool schema's defaults applied (`required: true` on each question), so the allowed input is
 * hashed the same way; an input that does not parse is hashed as sent (its frame cannot decode).
 */
function boundInput(tool: BoundToolName, input: unknown): unknown {
  if (tool !== ASK_USER_TOOL) return input;
  const parsed = askUserInputSchema.safeParse(input);
  return parsed.success ? parsed.data : input;
}

export class AllowedArtifactCalls {
  readonly #calls = new Map<string, Allowed>();

  #key(runId: string, toolCallId: string): string {
    return JSON.stringify([runId, toolCallId]);
  }

  /** Records an allowed call; ignores other tools and inputs without a canonical form. */
  record(
    runId: string,
    toolCallId: string,
    tool: string,
    input: unknown,
    options: {
      readonly ruleAllowed?: boolean;
      /** Already answered in the run before (KOBE-1094): recorded as used, so a repeat is "replayed". */
      readonly used?: boolean;
    } = {},
  ): void {
    if (!isArtifactTool(tool)) return;
    const hash = inputHash(boundInput(tool, input));
    if (hash === undefined) return;
    const key = this.#key(runId, toolCallId);
    if (this.#calls.has(key)) return;
    if (this.#calls.size >= ALLOWED_MAX) {
      const oldest = this.#calls.keys().next();
      if (!oldest.done) this.#calls.delete(oldest.value);
    }
    this.#calls.set(key, {
      tool,
      hash,
      used: options.used === true,
      ruleAllowed: options.ruleAllowed === true,
    });
  }

  /**
   * Whether the policy allowed this call outright (a rule), so no approval is asked
   * (`commit_project`, KOBE-579). False for a deferred approval and for a missing or evicted
   * entry: fail closed.
   */
  ruleAllowed(runId: string, toolCallId: string): boolean {
    return this.#calls.get(this.#key(runId, toolCallId))?.ruleAllowed === true;
  }

  check(runId: string, toolCallId: string, tool: string, input: unknown): AllowedVerdict {
    const allowed = this.#calls.get(this.#key(runId, toolCallId));
    if (allowed?.tool !== tool) return "not_allowed";
    return allowed.hash === inputHash(input) ? "ok" : "input_mismatch";
  }

  /**
   * Like {@link check}, but the allowance is single use (memory, project commits and the other non-idempotent tools): the first
   * matching call takes it, in this one synchronous step before any work starts, and a repeat is
   * "replayed". Artifact and file calls keep using `check`: they are idempotent in the database.
   */
  consume(
    runId: string,
    toolCallId: string,
    tool: string,
    input: unknown,
  ): AllowedVerdict | "replayed" {
    const verdict = this.check(runId, toolCallId, tool, input);
    if (verdict !== "ok") return verdict;
    const allowed = this.#calls.get(this.#key(runId, toolCallId));
    if (!allowed || allowed.used) return "replayed";
    allowed.used = true;
    return "ok";
  }

  /**
   * Gives back an allowance {@link consume} just took for a call that was refused before its
   * action ran (the gate's in-flight cap, KOBE-946, or its check after the allowance, KOBE-953),
   * so the same call can be sent again. Only the
   * gate calls it, in the same synchronous step as the consume; it never creates an allowance.
   */
  release(runId: string, toolCallId: string): void {
    const allowed = this.#calls.get(this.#key(runId, toolCallId));
    if (allowed) allowed.used = false;
  }
}
