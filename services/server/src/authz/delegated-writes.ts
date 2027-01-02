import { createMiddleware } from "hono/factory";
import { delegationOf } from "../kaiju-mcp/delegation.js";

/**
 * Where an agent changes nothing with its member's rights (KOBE-1214, Shared Folders SE4): the
 * member's approvals and the policy rules, projects and shared folders, conversations and My files.
 * In a browser these are the member's own decisions and work. An agent has tools of its own for
 * them (`save_shared_files`, `propose_file_edit`, `commit_project`, ...), which reach the server over
 * the sandbox's connection, where the policy decides each call; none of them is a route here.
 *
 * Paths are under `/v1` and cover everything below them, so a route added later is refused too.
 */
export const MEMBER_WRITE_AREAS = [
  "/projects",
  "/threads",
  "/workspace",
  "/approvals",
  "/me/approvals",
  "/team/policy",
  "/site/policy",
] as const;

export interface AllowedDelegatedWrite {
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** As the route is declared, without `/v1`: `/projects/:id/opened`. */
  readonly path: string;
  /** Which Kaiju tool calls it, and why its approval is enough. */
  readonly why: string;
}

/**
 * The writes of {@link MEMBER_WRITE_AREAS} a Kaiju tool may make for its member. Empty: no Kaiju tool
 * uses one (`kaiju-mcp/shared-folders-out-of-reach.test.ts`). An entry needs a security review.
 */
export const DELEGATED_WRITES_ALLOWED: readonly AllowedDelegatedWrite[] = [];

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const matches = (allowed: AllowedDelegatedWrite, method: string, path: string): boolean => {
  const want = `/v1${allowed.path}`.split("/");
  const got = path.split("/");
  return (
    allowed.method === method &&
    want.length === got.length &&
    want.every((part, i) => (part.startsWith(":") ? got[i] !== "" : part === got[i]))
  );
};

/** 403 `member_session_required` for a delegated session's write; a member's request passes. */
export const memberWritesOnly = (allowed = DELEGATED_WRITES_ALLOWED) =>
  createMiddleware(async (c, next) => {
    if (
      SAFE_METHODS.has(c.req.method) ||
      delegationOf(c) === undefined ||
      allowed.some((a) => matches(a, c.req.method, c.req.path))
    ) {
      return next();
    }
    return c.json(
      {
        code: "member_session_required",
        message: "Only a member can do this, in Kaiju itself. An agent can't do it for them.",
      },
      403,
    );
  });
