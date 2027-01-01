import type { Context } from "hono";
import { GitHostError } from "../git-hosts/adapter.js";
import { BackupReadError } from "../skills/restore/from-backup.js";
import { BackupRefusal } from "../skills/team-backup/host.js";

/** What both restore routes (KOBE-1195) answer when the backup can't be read. */
export async function answerRead(c: Context, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof BackupRefusal) return c.json({ code: err.code, message: err.message }, 409);
    if (err instanceof GitHostError || err instanceof BackupReadError)
      return c.json({ code: "host_error", message: err.message }, 502);
    throw err;
  }
}

export const tooMany = (c: Context) =>
  c.json({ code: "rate_limited", message: "Too many tries. Wait a few minutes." }, 429);
