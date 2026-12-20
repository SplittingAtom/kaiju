/**
 * Connector prompts in the `/` menu (KOBE-988, MCP-6), the pure half. The Workspace's enabled
 * connector prompts are offered after the registry's actions as `/<connector>-<prompt>`; a pick
 * opens the prompt's form (its fields, with the connector's suggestions) and never runs or sends
 * anything by itself. A word a Kaiju action or a Pi command already has is never a prompt's.
 */
import type { TriggerItem } from "@assistant-ui/react";
import { promptLabel, promptSlashWord, type ConnectorPrompt } from "../chat/connector-prompts";
import { piCommand } from "./pi-commands";
import { SLASH_TRIGGER, type SlashEntry, type SlashQuery } from "./slash";

/** `TriggerItem.type` of a connector prompt. */
export const SLASH_PROMPT = "prompt";

export interface PromptEntry {
  readonly slash: string;
  readonly prompt: ConnectorPrompt;
}

/**
 * The enabled prompts with their `/` words, in the server's order (connector, then prompt). A
 * word taken by an action, a Pi command or an earlier prompt is left out.
 */
export function promptEntries(
  prompts: readonly ConnectorPrompt[],
  entries: readonly SlashEntry[],
): readonly PromptEntry[] {
  const taken = new Set(entries.map((e) => e.slash));
  const out: PromptEntry[] = [];
  for (const prompt of prompts) {
    if (!prompt.enabled) continue;
    const slash = promptSlashWord(prompt);
    if (taken.has(slash) || piCommand(slash) !== undefined) continue;
    taken.add(slash);
    out.push({ slash, prompt });
  }
  return out;
}

const promptId = (e: PromptEntry) => `prompt:${e.prompt.connectorId}:${e.prompt.name}`;

const promptItem = (e: PromptEntry): TriggerItem => ({
  id: promptId(e),
  type: SLASH_PROMPT,
  label: `${SLASH_TRIGGER}${e.slash}`,
  description: `${promptLabel(e.prompt)} (from ${e.prompt.connectorName})`,
  metadata: { arg: null, blocker: null },
});

/**
 * The prompt rows for `query`: those whose word starts with what is typed; after a full word and
 * a space, that prompt alone (its fields are filled in its form, not typed after the word).
 */
export function promptItems(
  query: SlashQuery,
  prompts: readonly PromptEntry[],
): readonly TriggerItem[] {
  const name = query.name.toLowerCase();
  if (query.arg !== undefined) {
    const exact = prompts.find((p) => p.slash === name);
    return exact === undefined ? [] : [promptItem(exact)];
  }
  return prompts.filter((p) => p.slash.startsWith(name)).map(promptItem);
}

/** The prompt a picked row stands for, if it is a prompt row. */
export function pickedPrompt(
  item: TriggerItem,
  prompts: readonly PromptEntry[],
): ConnectorPrompt | undefined {
  if (item.type !== SLASH_PROMPT) return undefined;
  return prompts.find((p) => promptId(p) === item.id)?.prompt;
}
