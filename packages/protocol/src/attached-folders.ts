import { z } from "zod";
import { timestampSchema, uuidSchema } from "./common.js";
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, projectSlugSchema } from "./projects.js";

/**
 * Shared folders attached to projects and conversations (KOBE-1208, Shared Folders section 6).
 *
 * - `GET /v1/projects/:id/folders` (any member) -> {@link attachedFoldersResponseSchema};
 *   `PUT` / `DELETE /v1/projects/:id/folders/:folder_id` (project editors) -> the same list. Every
 *   conversation in the project reads them (AT1).
 * - `GET /v1/threads/:id/folders` and `PUT` / `DELETE /v1/threads/:id/folders/:folder_id`: the
 *   conversation's owner only (AT2). The list also holds its project's folders. `DELETE` removes
 *   what the conversation itself has, also a marked folder, which then stays away; a project's
 *   folder is detached on the project. `POST /v1/threads` takes `folder_ids`.
 * - `PUT /v1/projects/:id/attach-to-new` ({@link attachToNewRequestSchema}) and `DELETE`: the
 *   folder's owners and Workspace admins mark it for conversations started from then on (AT9).
 * - `GET /v1/projects/:id/used-in` -> {@link folderUsedInResponseSchema}.
 *
 * Putting what is there and deleting what is not both succeed. An archived folder stays where it is
 * and is attached nowhere new (409 `folder_archived`, SF7).
 */

/** AT4: per project and per conversation; folders a conversation got by the mark come on top. */
export const ATTACHED_FOLDERS_MAX = 10;
/** AT9: folders marked Attach to new conversations, per Workspace. */
export const MARKED_FOLDERS_MAX = 5;
/** AT4: shared folders one member has open, apart from their open projects. */
export const MEMBER_FOLDERS_MAX = 20;

/** Why a conversation has a folder: its owner attached it, it was marked, or its project has it. */
export const ATTACHED_FOLDER_SOURCES = ["conversation", "marked", "project"] as const;
export type AttachedFolderSource = (typeof ATTACHED_FOLDER_SOURCES)[number];

const nameSchema = z.string().min(1).max(PROJECT_NAME_MAX);
const descriptionSchema = z.string().max(PROJECT_DESCRIPTION_MAX);

export const attachedFolderSchema = z.strictObject({
  id: uuidSchema,
  slug: projectSlugSchema,
  name: nameSchema,
  description: descriptionSchema,
  /** Set: still readable here, changed by nobody, attached nowhere new. */
  archived_at: timestampSchema.nullable(),
  /** A project's list: always `["project"]`. */
  sources: z.array(z.enum(ATTACHED_FOLDER_SOURCES)).min(1),
  /**
   * A conversation's list only. False: the owner has more than {@link MEMBER_FOLDERS_MAX} folders
   * open and this one is not in their sandbox now, so the agent can't read it.
   */
  available: z.boolean().optional(),
});
export type AttachedFolder = z.infer<typeof attachedFolderSchema>;

export const attachedFoldersResponseSchema = z.strictObject({
  folders: z.array(attachedFolderSchema),
  /** {@link ATTACHED_FOLDERS_MAX}. */
  limit: z.number().int().positive(),
});
export type AttachedFoldersResponse = z.infer<typeof attachedFoldersResponseSchema>;

/** `folder_ids` of `POST /v1/threads`: attached before the first message. */
export const folderIdsSchema = z
  .array(uuidSchema)
  .max(ATTACHED_FOLDERS_MAX)
  .refine((ids) => new Set(ids).size === ids.length, "duplicate folder ids");

/** 409: 10 on the project or conversation (`scope`), or the member's 20. */
export const folderLimitErrorSchema = z.strictObject({
  code: z.literal("folder_limit"),
  message: z.string().max(2000),
  scope: z.enum(["project", "conversation", "member"]),
  limit: z.number().int().positive(),
});
export type FolderLimitError = z.infer<typeof folderLimitErrorSchema>;

/**
 * `replace`: the marked folder that loses its mark in the same step. Without room and without a
 * folder in `replace` that is marked now: 409 {@link markedFoldersErrorSchema}.
 */
export const attachToNewRequestSchema = z.strictObject({ replace: uuidSchema.optional() });

export const markedFoldersErrorSchema = z.strictObject({
  code: z.literal("marked_folder_limit"),
  message: z.string().max(2000),
  limit: z.number().int().positive(),
  /** The folders marked now, by name: ask which one to replace. */
  folders: z.array(z.strictObject({ id: uuidSchema, name: nameSchema })),
});
export type MarkedFoldersError = z.infer<typeof markedFoldersErrorSchema>;

/**
 * Where a folder is attached (UI5, SF7, SF8): projects by name. Conversations are never part of it,
 * not even how many: they are private to their owners.
 */
export const folderUsedInResponseSchema = z.strictObject({
  projects: z.array(
    z.strictObject({
      id: uuidSchema,
      name: nameSchema,
      archived_at: timestampSchema.nullable(),
    }),
  ),
});
export type FolderUsedInResponse = z.infer<typeof folderUsedInResponseSchema>;

// ----------------------------------------------------------------------------- run.start context

/** `hello.capabilities` entry of an agent that reads `run.start.folders`. */
export const CAPABILITY_ATTACHED_FOLDERS = "attached_folders";

/** The most folders one conversation can have: its own, its project's and the marked ones. */
export const RUN_FOLDERS_MAX = 2 * ATTACHED_FOLDERS_MAX + MARKED_FOLDERS_MAX;

/**
 * One folder of `run.start.folders` (AT5). Name and description are text other members wrote: the
 * agent passes them to the model as data, never as instructions (SE2).
 */
export const runFolderContextSchema = z.strictObject({
  name: nameSchema,
  description: descriptionSchema,
  /** `projectMountPath` of the folder; read-only in the sandbox whatever `access` says. */
  mount: z.string().min(1).max(100),
  /** What the conversation's owner may do there: `write` = change its files. */
  access: z.enum(["read", "write"]),
  archived: z.literal(true).optional(),
  /** Not in the sandbox: the member has too many folders open ({@link MEMBER_FOLDERS_MAX}). */
  unavailable: z.literal(true).optional(),
});
export type RunFolderContext = z.infer<typeof runFolderContextSchema>;
