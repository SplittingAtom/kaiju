/**
 * "Build an agent" (`/agent`) and "Make an agent from this conversation" (KOBE-1034, spec
 * agent-builder 5.4 entries 1 and 2, AB-5, AB-16). Both run the agent-creator interview in the
 * **current** conversation, as `/skill` does (KOBE-962): the composer gets the request (not sent:
 * the member reads and sends it, so no model turn is spent unasked). agent-creator then creates the
 * member's agent draft with the agent draft tools as soon as it has a name, a description and
 * instructions, and the builder tab opens after that first save.
 *
 * "From this conversation" asks agent-creator to read the conversation's **setup** (the member's
 * own instructions, the skills and connector tools used, the model: `read_agent_draft` with
 * `include: ["setup"]`) and to propose the agent; the member reviews the proposal before anything
 * is saved, and the server refuses a proposal that quotes tool results, files or anyone else's
 * text (`quoted_data`).
 *
 * A conversation the member can only read (a shared one) can't take a message, so there both open
 * a new conversation with the Kaiju agent (which carries agent-creator) and the interview request
 * in its composer. Nothing of the read-only conversation is copied: an agent carries setup only.
 */
import type { ApiResult } from "../api/client";
import type { ChatApi } from "../chat/api";
import { KAIJU_AGENT_KEY } from "../skills/from-conversation";

/** `/agent` in the member's own conversation: the interview starts here. */
export const IN_THREAD_AGENT_PROMPT = [
  "Use the agent-creator skill to build a new agent with me.",
  "Interview me about what it is for, ask one or two questions at a time,",
  "and start my agent draft as soon as you know its name, description and first instructions, so I can follow and edit it in the agent builder.",
].join(" ");

/** "Make an agent from this conversation": a proposal from this conversation's setup. */
export const FROM_CONVERSATION_AGENT_PROMPT = [
  "Use the agent-creator skill to make an agent from this conversation.",
  "Read this conversation's setup (my instructions, the skills and connector tools used, the model) and ask me only about the gaps.",
  "Propose the agent for me to review before anything is saved; take the setup only, never file contents or tool results.",
].join(" ");

export type AgentRequestKind = "interview" | "conversation";

export const agentPrompt = (kind: AgentRequestKind): string =>
  kind === "conversation" ? FROM_CONVERSATION_AGENT_PROMPT : IN_THREAD_AGENT_PROMPT;

/** The request in the current conversation's composer (shown at once when open). Nothing is sent. */
export function startAgentInThread(
  deps: { readonly prefill: (threadId: string, text: string) => void },
  threadId: string,
  kind: AgentRequestKind,
): void {
  deps.prefill(threadId, agentPrompt(kind));
}

/**
 * From a conversation the member can only read: a new conversation with the Kaiju agent and the
 * interview request in its composer (nothing copied from the read-only one); the new thread's id.
 */
export async function startAgentConversation(
  deps: {
    readonly api: ChatApi;
    readonly prefill: (threadId: string, text: string) => void;
  },
  source: { readonly title: string },
): Promise<ApiResult<{ readonly threadId: string }>> {
  const agents = await deps.api.runnableAgents();
  if (!agents.ok) return agents;
  const kaiju = agents.data.find((a) => a.galleryKey === KAIJU_AGENT_KEY);
  if (!kaiju)
    return {
      ok: false,
      error: {
        status: 0,
        code: "client_error",
        message: "The Kaiju agent isn't available in this team, so agent-creator can't run.",
      },
    };
  const thread = await deps.api.createThread(`Agent from: ${source.title}`.slice(0, 200), null, {
    agentId: kaiju.id,
    test: false,
  });
  if (!thread.ok) return thread;
  deps.prefill(thread.data.threadId, IN_THREAD_AGENT_PROMPT);
  return { ok: true, status: 201, data: { threadId: thread.data.threadId } };
}
