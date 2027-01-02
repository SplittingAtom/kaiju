import type { Context } from "hono";
import type { KaijuDb } from "@kaiju/db";
import type { TeamVariables } from "../authz/middleware.js";
import { admitOperation, OPERATION_LIMITS, rateLimited } from "../operation-limits.js";

/**
 * What the routes that make files of My files readable for the Workspace have in common: Promote to
 * project and Share with workspace (KOBE-1205), and adding files to a shared folder (KOBE-1206).
 */

/** The member was told of other files than there are now. */
export const FILES_CHANGED =
  "Files were added or removed since you looked, so nothing was shared. Check what would go along, then try again. If an agent is still working in this folder, wait until it is done.";

/** A page from before KOBE-1206 doesn't say which files the member was told of. */
export const NOT_TOLD =
  "Nothing was shared. Reload the page to see which files would go along, then try again. Through the API: send files_sha256 from GET /v1/projects/from-folder/preview.";

/** The previews, which list up to 1,000 files and can ask the sandbox to push. */
export async function admitPreview(
  c: Context<{ Variables: TeamVariables }>,
  db: KaijuDb,
): Promise<Response | undefined> {
  const limit = OPERATION_LIMITS.sharePreview;
  const verdict = await admitOperation(db, limit, c.get("user").id);
  return verdict.allowed ? undefined : rateLimited(c, limit, verdict);
}
