import type { Chat } from "./chat.js";
import { toolTurn } from "./gate5.js";

/**
 * Since KOBE-975 (Chris 2026-12-12) a card app has no manual launcher: the composer's + menu lost
 * Apps, and the rail's Apps tab holds only pickers. A card app opens when the agent calls its
 * opening tool, so a spec opens one the same way: a turn that calls the tool (the scripted model on
 * k3d runs `tool: <name> <json>`; a real model is told to call it).
 */
export interface AgentApp {
  readonly connectorName: string;
  /** The app's opening tool, as `GET /v1/team/apps` lists it (unqualified). */
  readonly tool: string;
}

/** The opening tool's Pi name: `mcp__<connector, - as _>__<tool>`. */
export function appToolName(app: AgentApp): string {
  return `mcp__${app.connectorName.replace(/-/g, "_")}__${app.tool}`;
}

/** Asks the agent to call the app's opening tool; resolves when the answer has finished. */
export async function openByAgent(
  chat: Chat,
  app: AgentApp,
  args: Record<string, unknown> = {},
): Promise<string> {
  return chat.ask(toolTurn(appToolName(app), args));
}
