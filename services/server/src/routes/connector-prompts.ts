import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  CONNECTOR_PROMPT_ARG_NAME_PATTERN,
  CONNECTOR_PROMPT_ARG_VALUE_MAX,
  CONNECTOR_PROMPT_NAME_PATTERN,
  CONNECTOR_PROMPT_TEXT_MAX_BYTES,
  checkPromptArguments,
} from "@kaiju/db";
import { recordAuditAfter } from "../audit/record.js";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { PromptAnswer, PromptCall, ProbeCredentialKind } from "../connectors/probe.js";
import { setTeamPrompts, teamPrompts, usablePrompt } from "../connectors/prompt-store.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, param, parseBody } from "../http/request.js";
import { createRateLimiter } from "../sandbox/rate-limit.js";

/**
 * Connector prompts as slash commands (`/v1/connector-prompts`, KOBE-988, MCP-6; D27 as amended
 * 2026-12-19). Members list the prompts their Workspace offers and expand one: the server fetches
 * the text (`prompts/get` through mcp-proxy with the member's own credential), checks it (text
 * only, capped) and returns it to the member's composer, where it is shown before sending and is
 * sent, if at all, as the member's own message. Pi never sees a prompt call. Argument completion
 * (`completion/complete`) goes the same way. Workspace admins choose which Site-approved prompts
 * of their enabled connectors the Workspace offers (off by default). Every use is audited without
 * the argument values or the text.
 */

const promptName = z.string().regex(CONNECTOR_PROMPT_NAME_PATTERN);
const argName = z.string().regex(CONNECTOR_PROMPT_ARG_NAME_PATTERN);
const argValues = z
  .record(argName, z.string().max(CONNECTOR_PROMPT_ARG_VALUE_MAX))
  .refine((r) => Object.keys(r).length <= 32);

export const expandSchema = z.strictObject({ name: promptName, arguments: argValues });
export const completeSchema = z.strictObject({
  name: promptName,
  argument: z.strictObject({
    name: argName,
    value: z.string().max(CONNECTOR_PROMPT_ARG_VALUE_MAX),
  }),
  context: argValues.optional(),
});
export const enableSchema = z.strictObject({ enabled: z.array(promptName).max(200) });
const idSchema = z.uuid();

/** Expansions and completions per member: a burst, then a steady rate (per server process). */
export const PROMPT_RATE = { capacity: 30, refillPerSecond: 1 } as const;

const REFUSALS: Readonly<Record<string, string>> = {
  embedded_resource:
    "This prompt includes an embedded resource or file link. Kaiju inserts text prompts only.",
  unsupported_content: "This prompt includes images or audio. Kaiju inserts text prompts only.",
  not_user_message:
    "This prompt includes an assistant message. Kaiju inserts only text you would send yourself.",
  too_large: "This prompt's text is too long to insert (64 KB at most).",
  empty: "This prompt returned no text.",
  invalid: "The connector's answer could not be read.",
};

const notFound = (c: Context) =>
  c.json(
    {
      code: "prompt_not_found",
      message: "That prompt is not offered in this workspace. Ask a workspace admin to enable it.",
    },
    404,
  );

export function connectorPromptsRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  const limiter = createRateLimiter(PROMPT_RATE);
  app.use(requireTeam(deps));

  // The approved prompts of the Workspace's enabled connectors, each with whether it is offered.
  app.get("/", requireTeamPermission("team.read"), async (c) => {
    const prompts = await teamPrompts(db, c.get("team").id);
    return c.json({
      prompts: prompts.map((p) => ({
        connector_id: p.connectorId,
        connector_name: p.connectorName,
        name: p.name,
        title: p.definition.title ?? null,
        description: p.definition.description ?? null,
        arguments: p.definition.arguments.map((a) => ({
          name: a.name,
          title: a.title ?? null,
          description: a.description ?? null,
          required: a.required,
        })),
        enabled: p.enabled,
      })),
    });
  });

  // A Workspace admin replaces the list of offered prompts of one enabled connector.
  app.put("/:connectorId", requireTeamPermission("team.connectors.manage"), async (c) => {
    const id = param(c, "connectorId", idSchema);
    if (!id.success) return notFound(c);
    const body = await parseBody(c, enableSchema);
    if (!body) return invalidRequest(c, "Send enabled: the prompt names to offer (at most 200).");
    const result = await setTeamPrompts(db, c.get("team").id, id.data, body.enabled);
    if (result.ok) return c.json({ enabled: result.enabled });
    return result.error === "not_enabled"
      ? c.json(
          {
            code: "connector_not_enabled",
            message: "Enable the connector for this workspace first.",
          },
          404,
        )
      : c.json(
          {
            code: "unknown_prompt",
            message: "Pick only prompts a Site admin approved for this connector.",
          },
          422,
        );
  });

  /** The member's own credential for the connector, labelled for the proxy (none: no secret). */
  const credentialOf = async (
    c: Context<{ Variables: TeamVariables }>,
    connector: { readonly id: string; readonly authKind: string },
  ): Promise<
    | { readonly ok: true; readonly secret?: string; readonly kind: ProbeCredentialKind }
    | { readonly ok: false; readonly response: Response }
  > => {
    if (connector.authKind === "none") return { ok: true, kind: "api_key" };
    const revealed = await deps.mcp.revealForMember(
      c.get("team").id,
      c.get("user").id,
      connector.id,
    );
    if (!revealed.ok) {
      return {
        ok: false,
        response:
          revealed.failure === "unavailable"
            ? c.json(
                {
                  code: "credential_unavailable",
                  message: "Your connector credentials are unavailable right now. Try again.",
                },
                502,
              )
            : c.json(
                {
                  code: "not_connected",
                  message: "Connect your account for this connector first (My connectors).",
                },
                409,
              ),
      };
    }
    const cred = revealed.credential;
    return cred.kind === "oauth"
      ? { ok: true, secret: cred.accessToken, kind: "access_token" }
      : { ok: true, secret: cred.apiKey, kind: "api_key" };
  };

  /** Rate limit, the usable prompt, the credential: shared by expand and complete. */
  const prepare = async (c: Context<{ Variables: TeamVariables }>, name: string) => {
    if (limiter.take(c.get("user").id) > 0) {
      return {
        ok: false as const,
        response: c.json(
          { code: "rate_limited", message: "Too many prompt requests. Wait a moment." },
          429,
        ),
      };
    }
    const id = param(c, "connectorId", idSchema);
    const usable = id.success ? await usablePrompt(db, c.get("team").id, id.data, name) : undefined;
    if (!usable) return { ok: false as const, response: notFound(c) };
    const credential = await credentialOf(c, usable.connector);
    if (!credential.ok) return credential;
    return { ok: true as const, usable, credential };
  };

  const ask = (
    usable: { readonly connector: { readonly id: string; readonly url: string } },
    credential: { readonly secret?: string; readonly kind: ProbeCredentialKind },
    call: PromptCall,
  ): Promise<PromptAnswer> =>
    deps.connectorProbe.prompts
      ? deps.connectorProbe.prompts(
          usable.connector.url,
          credential.secret,
          usable.connector.id,
          credential.kind,
          call,
        )
      : Promise.resolve({ ok: false, failure: "proxy_unavailable" });

  // Expands one prompt into text for the member's composer (never sent from here).
  app.post("/:connectorId/expand", requireTeamPermission("team.chat"), async (c) => {
    const body = await parseBody(c, expandSchema);
    if (!body) return invalidRequest(c, "Send name and arguments (text values).");
    const ready = await prepare(c, body.name);
    if (!ready.ok) return ready.response;
    const args = checkPromptArguments(ready.usable.definition, body.arguments);
    if (!args) {
      return c.json(
        {
          code: "invalid_arguments",
          message: "Fill in every required field, and only the prompt's own fields.",
        },
        422,
      );
    }
    const answer = await ask(ready.usable, ready.credential, {
      method: "prompts/get",
      name: body.name,
      arguments: args,
    });
    if (!answer.ok) {
      if (answer.failure === "prompt_refused") {
        const reason = answer.reason ?? "invalid";
        return c.json(
          { code: "prompt_refused", reason, message: REFUSALS[reason] ?? REFUSALS.invalid },
          422,
        );
      }
      return c.json(
        {
          code: "prompt_failed",
          failure: answer.failure,
          message:
            answer.failure === "auth_required"
              ? "The connector refused your credentials. Reconnect your account (My connectors)."
              : "The connector did not answer. Try again.",
        },
        502,
      );
    }
    const text = answer.text ?? "";
    if (text.trim() === "" || Buffer.byteLength(text, "utf8") > CONNECTOR_PROMPT_TEXT_MAX_BYTES) {
      const reason = text.trim() === "" ? "empty" : "too_large";
      return c.json({ code: "prompt_refused", reason, message: REFUSALS[reason] }, 422);
    }
    await recordAuditAfter(db, {
      action: "mcp.connector.prompt_used",
      teamId: c.get("team").id,
      target: {
        connectorId: ready.usable.connector.id,
        name: ready.usable.connector.name,
        command: body.name,
        arguments: Object.keys(args).length,
      },
    });
    return c.json({ text });
  });

  // Completion values for one argument (`completion/complete`), for the argument field.
  app.post("/:connectorId/complete", requireTeamPermission("team.chat"), async (c) => {
    const body = await parseBody(c, completeSchema);
    if (!body) return invalidRequest(c, "Send name, argument {name, value} and optional context.");
    const ready = await prepare(c, body.name);
    if (!ready.ok) return ready.response;
    const declared = new Set(ready.usable.definition.arguments.map((a) => a.name));
    const context = body.context ?? {};
    if (!declared.has(body.argument.name) || Object.keys(context).some((k) => !declared.has(k))) {
      return c.json(
        { code: "invalid_arguments", message: "Name only the prompt's own fields." },
        422,
      );
    }
    const answer = await ask(ready.usable, ready.credential, {
      method: "completion/complete",
      name: body.name,
      argument: body.argument,
      ...(body.context === undefined ? {} : { context: body.context }),
    });
    if (!answer.ok) {
      return c.json(
        { code: "prompt_failed", failure: answer.failure, message: "No suggestions right now." },
        502,
      );
    }
    return c.json({ values: answer.values ?? [], has_more: answer.hasMore === true });
  });

  return app;
}
