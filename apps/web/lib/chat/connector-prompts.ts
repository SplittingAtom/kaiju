import { apiRequest, type ApiResult } from "../api/client";

/**
 * Connector prompts as slash commands (KOBE-988, MCP-6): the prompts a Workspace offers, from
 * connectors a Site admin approved them on and Workspace admins enabled them for. A member picks
 * one from the `/` menu, fills its fields (with the connector's suggestions), and Kaiju fetches
 * the text server-side and puts it in the composer: it is shown before sending and sent, if at
 * all, as the member's own message. Nothing here is ever sent to the agent as a command.
 */
export interface ConnectorPromptArgument {
  readonly name: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly required: boolean;
}

export interface ConnectorPrompt {
  readonly connectorId: string;
  readonly connectorName: string;
  readonly name: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly arguments: readonly ConnectorPromptArgument[];
  /** Whether the Workspace offers it (only enabled ones are in the composer). */
  readonly enabled: boolean;
}

const BASE = "/v1/connector-prompts";
const enc = encodeURIComponent;

export function listConnectorPrompts(
  teamId: string,
  signal?: AbortSignal,
): Promise<ApiResult<{ readonly prompts: readonly ConnectorPrompt[] }>> {
  return apiRequest(BASE, { teamId, signal });
}

/** A Workspace admin's choice of offered prompts for one connector (replaces the list). */
export function setConnectorPrompts(
  teamId: string,
  connectorId: string,
  enabled: readonly string[],
): Promise<ApiResult<{ readonly enabled: readonly string[] }>> {
  return apiRequest(`${BASE}/${enc(connectorId)}`, {
    method: "PUT",
    json: { enabled },
    teamId,
  });
}

/** The prompt's text for the member's composer (fetched by the server; never sent from here). */
export function expandConnectorPrompt(
  teamId: string,
  prompt: Pick<ConnectorPrompt, "connectorId" | "name">,
  values: Readonly<Record<string, string>>,
): Promise<ApiResult<{ readonly text: string }>> {
  return apiRequest(`${BASE}/${enc(prompt.connectorId)}/expand`, {
    method: "POST",
    json: { name: prompt.name, arguments: values },
    teamId,
  });
}

/** The connector's suggestions for one field, given what is typed and the other fields. */
export function completeConnectorPrompt(
  teamId: string,
  prompt: Pick<ConnectorPrompt, "connectorId" | "name">,
  argument: { readonly name: string; readonly value: string },
  context: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<ApiResult<{ readonly values: readonly string[]; readonly hasMore: boolean }>> {
  return apiRequest(`${BASE}/${enc(prompt.connectorId)}/complete`, {
    method: "POST",
    json: { name: prompt.name, argument, ...(Object.keys(context).length > 0 ? { context } : {}) },
    teamId,
    signal,
  });
}

/** Lowercase letters, digits and `-`: what a `/` word is made of here. */
function wordPart(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/** The prompt's `/` word: `<connector>-<prompt>`, e.g. `/catalyst-summarize-table`. */
export function promptSlashWord(prompt: Pick<ConnectorPrompt, "connectorName" | "name">): string {
  return `${wordPart(prompt.connectorName)}-${wordPart(prompt.name)}`;
}

/** What the prompt is called in the menu and its dialog. */
export function promptLabel(prompt: Pick<ConnectorPrompt, "title" | "name">): string {
  return prompt.title ?? prompt.name;
}

/** A field's label. */
export function argumentLabel(arg: ConnectorPromptArgument): string {
  return arg.title ?? arg.name;
}
