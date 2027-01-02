import { z } from "zod";
import { uuidSchema } from "./common.js";
import type { ArgPattern } from "./glob.js";
import { SAVE_SHARED_FILES_TOOL } from "./shared-file-tools.js";

/**
 * What a remembered approval or an allow rule for `save_shared_files` covers (KOBE-1212; Shared
 * Folders AP2): one shared folder or project by its id, or (a Workspace's allow rule only) every
 * shared folder. It is the rule's `arg_pattern`, in exactly one of the two forms below, over the
 * `place` the server adds to the call when it decides ({@link savePlaceSchema}). The path the agent
 * sends is never used for it: a path can come to mean another folder after a rename.
 *
 * "Every shared folder" doesn't include projects, also not the conversation's own: a project is
 * covered only by a rule that names it.
 */
const ID_POINTER = "/place/id";
const KIND_POINTER = "/place/kind";

/** The place of a shared file call as the server found it; never the sandbox's claim. */
export const savePlaceSchema = z.strictObject({
  kind: z.enum(["folder", "project"]),
  id: uuidSchema,
});
export type SavePlace = z.infer<typeof savePlaceSchema>;

export type SaveRuleTarget = { readonly id: string } | "all_folders";

export const saveRulePattern = (target: SaveRuleTarget): ArgPattern =>
  target === "all_folders" ? { [KIND_POINTER]: "folder" } : { [ID_POINTER]: target.id };

const idSchema = uuidSchema.refine((id) => id === id.toLowerCase());

/** What the pattern covers; undefined: not a pattern an allow rule for saving may have. */
export function saveRuleTarget(
  pattern: Readonly<Record<string, string>> | null | undefined,
): SaveRuleTarget | undefined {
  const [entry, ...more] = Object.entries(pattern ?? {});
  if (entry === undefined || more.length > 0) return undefined;
  const [pointer, value] = entry;
  if (pointer === KIND_POINTER) return value === "folder" ? "all_folders" : undefined;
  return pointer === ID_POINTER && idSchema.safeParse(value).success ? { id: value } : undefined;
}

/** What such a rule covers, as the lists show it. `deleted`: there is nothing it could allow. */
export const ruleCoversSchema = z.discriminatedUnion("what", [
  z.strictObject({ what: z.literal("all_folders") }),
  z.strictObject({
    what: z.literal("place"),
    id: uuidSchema,
    kind: z.enum(["folder", "project"]),
    name: z.string(),
    /** While archived nothing can be saved there; the rule counts again once it is restored. */
    archived: z.boolean(),
  }),
  z.strictObject({ what: z.literal("deleted"), id: uuidSchema }),
]);
export type RuleCovers = z.infer<typeof ruleCoversSchema>;

export const isSaveRule = (rule: {
  readonly effect: string;
  readonly tool_glob: string;
}): boolean => rule.effect === "allow" && rule.tool_glob === SAVE_SHARED_FILES_TOOL;
