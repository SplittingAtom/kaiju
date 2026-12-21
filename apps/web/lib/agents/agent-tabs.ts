/**
 * The agent builder's tab in the artifact column (KOBE-1035, spec docs/specs/agent-builder.md
 * §5.3, §11 choice 12): a tab of kind `agent`, `agent:<agentId>`, showing one agent's draft in the
 * shared editor at column width beside the chat. The server resolves the agent's scope (personal,
 * team) from the id, as `/v1/agents/:id` does. Like skill builders (`skill:<draftId>`) it is
 * remembered with the thread it was opened from (it belongs to that conversation and follows the
 * KOBE-947 split rule) and never collides with an artifact id or a file tab.
 *
 * Pages outside the workspace's providers (the Agents page and the full editor in the panel over
 * the chat) ask for things with window events the workspace listens to:
 * {@link requestOpenAgent} opens the tab in the conversation on screen, and
 * {@link requestAgentWithChat} starts a new conversation for agent-creator ("Build with chat"),
 * with the agent's tab beside it when one is named ("Edit beside chat").
 */
const PREFIX = "agent:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const agentTabId = (agentId: string): string => `${PREFIX}${agentId.toLowerCase()}`;

/** The agent a builder tab shows, or null for any other tab id. */
export function agentIdOfTab(id: string): string | null {
  if (!id.startsWith(PREFIX)) return null;
  const agentId = id.slice(PREFIX.length);
  return UUID.test(agentId) ? agentId.toLowerCase() : null;
}

export const isAgentTab = (id: string): boolean => agentIdOfTab(id) !== null;

/**
 * Opens `id` (a skill draft's builder) beside the agent builder it was made for (KOBE-1039, spec
 * 5.6, AB-9): right after the active agent tab, else after the last open agent tab, and makes it
 * active; with no agent tab open it opens at the end as any tab. At most `max` tabs stay (the
 * oldest go first, never the new one).
 */
export function openBesideAgent(
  tabs: { readonly open: readonly string[]; readonly active: string | null },
  id: string,
  max: number,
): { readonly open: readonly string[]; readonly active: string } {
  if (tabs.open.includes(id))
    return tabs.active === id
      ? (tabs as { open: readonly string[]; active: string })
      : { ...tabs, active: id };
  const anchor =
    tabs.active !== null && isAgentTab(tabs.active)
      ? tabs.active
      : [...tabs.open].reverse().find(isAgentTab);
  const at = anchor === undefined ? tabs.open.length : tabs.open.indexOf(anchor) + 1;
  const open = [...tabs.open.slice(0, at), id, ...tabs.open.slice(at)];
  // Drop the oldest tab that is neither the new one nor the agent tab it sits beside.
  while (open.length > max) {
    const drop = open.findIndex((t) => t !== id && t !== anchor);
    if (drop < 0) break;
    open.splice(drop, 1);
  }
  return { open, active: id };
}

export const OPEN_AGENT_EVENT = "kaiju:open-agent";

interface OpenAgentRequest {
  readonly agentId: string;
}

/** Opens an agent's builder beside the conversation on screen (from anywhere in the page). */
export function requestOpenAgent(agentId: string): void {
  window.dispatchEvent(
    new CustomEvent<OpenAgentRequest>(OPEN_AGENT_EVENT, { detail: { agentId } }),
  );
}

/** Calls `open` for every valid request; returns the unsubscribe. */
export function onOpenAgentRequest(open: (agentId: string) => void): () => void {
  const on = (e: Event) => {
    const agentId = (e as CustomEvent<Partial<OpenAgentRequest> | null>).detail?.agentId;
    if (typeof agentId === "string" && UUID.test(agentId)) open(agentId.toLowerCase());
  };
  window.addEventListener(OPEN_AGENT_EVENT, on);
  return () => window.removeEventListener(OPEN_AGENT_EVENT, on);
}

export const AGENT_WITH_CHAT_EVENT = "kaiju:agent-with-chat";

/** "Build with chat" (no agent) or "Edit beside chat" (the agent and its name, for the request). */
export interface AgentWithChatRequest {
  readonly agentId?: string;
  readonly name?: string;
}

/** How long a request waits for the workspace to listen (a page loaded by its address). */
const PENDING_MS = 60_000;

/**
 * The request no listener has taken yet: on a page loaded by its address, the panel shows before
 * the workspace (and its listener) mounts, so a quick Build with chat had nobody to hear it
 * (KOBE-1037). The first listener to subscribe takes it.
 */
let pending: { readonly request: AgentWithChatRequest; readonly at: number } | null = null;

/** The request as the workspace may act on it, or null when it is not valid. */
function validRequest(d: Partial<AgentWithChatRequest>): AgentWithChatRequest | null {
  if (d.agentId === undefined) return {};
  if (typeof d.agentId !== "string" || !UUID.test(d.agentId)) return null;
  if (typeof d.name !== "string" || d.name.trim() === "") return null;
  return { agentId: d.agentId.toLowerCase(), name: d.name };
}

/** Starts a new conversation for agent-creator, with the agent's tab beside it when named. */
export function requestAgentWithChat(request: AgentWithChatRequest): void {
  pending = { request, at: Date.now() };
  window.dispatchEvent(
    new CustomEvent<AgentWithChatRequest>(AGENT_WITH_CHAT_EVENT, { detail: request }),
  );
}

/**
 * Calls `start` for every valid request (a named agent needs an id and a name), and at once for
 * one made in the last minute that no listener took yet.
 */
export function onAgentWithChatRequest(start: (request: AgentWithChatRequest) => void): () => void {
  const on = (e: Event) => {
    pending = null;
    const request = validRequest(
      (e as CustomEvent<Partial<AgentWithChatRequest> | null>).detail ?? {},
    );
    if (request !== null) start(request);
  };
  window.addEventListener(AGENT_WITH_CHAT_EVENT, on);
  const waiting = pending;
  pending = null;
  if (waiting !== null && Date.now() - waiting.at <= PENDING_MS) {
    const request = validRequest(waiting.request);
    if (request !== null) start(request);
  }
  return () => window.removeEventListener(AGENT_WITH_CHAT_EVENT, on);
}
