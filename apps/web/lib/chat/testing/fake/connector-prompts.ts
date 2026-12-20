/** Connector prompts as slash commands (KOBE-988) (KOBE-717 area). */
import type { FakeCore } from "./core";
import { error, json, type FakeAnswer, type FakeRequest, type Json } from "./state";

/** Answers `/v1/connector-prompts` paths; undefined for any other. */
export function connectorPromptsArea(k: FakeCore, req: FakeRequest): FakeAnswer {
  const { method, url, body } = req;
  const parts = url.pathname.split("/").filter(Boolean); // v1, connector-prompts, id, action
  if (parts[1] !== "connector-prompts") return undefined;
  const [, , connectorId, action] = parts;
  if (connectorId === undefined && method === "GET") {
    return json(200, { prompts: k.connectorPrompts });
  }
  const prompt = k.connectorPrompts.find(
    (p) => p.connector_id === connectorId && p.name === body?.name && p.enabled === true,
  );
  if (action === "expand" && method === "POST") {
    if (!prompt) return error(404, "prompt_not_found", "That prompt is not offered here.");
    const name = String(body?.name);
    const args = (body?.arguments ?? {}) as Record<string, Json>;
    const text = k.promptTexts.get(name) ?? `${name}: ${JSON.stringify(args)}`;
    return json(200, { text });
  }
  if (action === "complete" && method === "POST") {
    if (!prompt) return error(404, "prompt_not_found", "That prompt is not offered here.");
    const typed = String((body?.argument as Record<string, Json> | undefined)?.value ?? "");
    return json(200, {
      values: k.promptSuggestions.filter((s) => s.startsWith(typed)),
      has_more: false,
    });
  }
  return undefined;
}
