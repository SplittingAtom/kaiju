import { z } from "zod";
import { idSchema, uuidSchema } from "../common.js";
import {
  commitProjectToolInputSchema,
  projectCommitFailFields,
  projectCommitOkFields,
} from "../project-commits.js";
import {
  sharedFilesCallShape,
  sharedFilesFailFields,
  sharedFilesOkFields,
} from "../shared-file-tools.js";
import { SANDBOX_WIRE_VERSION } from "./connection.js";

/** Project frames (KOBE-159, projects.ts), behind hello capability `projects`. Same shape as `frame()` in frames.ts.
 * WS-7 (KOBE-582): `project.file_propose` and `project.file_propose_result` were removed. */
function frame<T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
  return z.strictObject({ v: z.literal(SANDBOX_WIRE_VERSION), type: z.literal(type), ...shape });
}

/**
 * Sandbox -> server (KOBE-576, CM6): the `commit_project` call kaiju-policy let through, sent AFTER
 * the agent pushed its working copy. Answered by `project.commit_result` for the same
 * `request_id`. Needs `run.start.project.access: "write"`; refused in auto and scheduled runs.
 */
export const projectCommitFrameSchema = frame("project.commit", {
  request_id: idSchema,
  run_id: uuidSchema,
  thread_id: uuidSchema,
  tool_call_id: idSchema,
  tool: z.literal("commit_project"),
  input: commitProjectToolInputSchema,
});

/** Server -> sandbox. */
export const projectCommitResultFrameSchema = z.union([
  frame("project.commit_result", { request_id: idSchema, ...projectCommitOkFields }),
  frame("project.commit_result", { request_id: idSchema, ...projectCommitFailFields }),
]);

const sharedFilesFields = {
  request_id: idSchema,
  run_id: uuidSchema,
  thread_id: uuidSchema,
  tool_call_id: idSchema,
};
/**
 * Sandbox -> server (KOBE-1211): a `save_shared_files` or `delete_shared_files` call kaiju-policy let
 * through, a save after the agent pushed My files. Behind capability `shared_file_tools`. Answered by
 * one `shared_files.result`, which for an open approval comes only after the member decided.
 */
export const sharedFilesFrameSchema = z.union([
  frame("shared_files.change", { ...sharedFilesFields, ...sharedFilesCallShape.save }),
  frame("shared_files.change", { ...sharedFilesFields, ...sharedFilesCallShape.delete }),
]);

/** Server -> sandbox. */
export const sharedFilesResultFrameSchema = z.union([
  frame("shared_files.result", { request_id: idSchema, ...sharedFilesOkFields }),
  frame("shared_files.result", { request_id: idSchema, ...sharedFilesFailFields }),
]);
