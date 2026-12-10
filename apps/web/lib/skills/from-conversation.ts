/**
 * "Make a skill from this" (`/skill`). Since KOBE-962 (skill builder SB-11) it runs the
 * skill-creator interview in the **current** conversation: the composer gets the request (not
 * sent: the member reads and sends it, so no model turn is spent unasked), and skill-creator
 * starts the member's skill draft with the draft tools as soon as it has a name and description,
 * so the builder can open after that first save. {@link startSkillInThread} does this.
 *
 * A conversation the member can only read (a shared one) can't take a message, so there it keeps
 * the older way (KOBE-322, spec SK10 start 2): a new conversation with the Kaiju agent
 * (which carries skill-creator), with the source conversation attached as a Markdown file. An
 * attachment lands read-only in the new thread's `/workspace/uploads/<thread>/`, so the source
 * thread itself is never touched. The composer is prefilled with the request to skill-creator
 * (build the skill under `/workspace/skills/<name>/`) and the file attached, but nothing is sent:
 * the member reads it and sends it, so no model turn is spent unasked (coordinator, KOBE-322
 * review). skill-creator then saves the result as a private draft (`save_skill_draft`, KOBE-442);
 * Save to Workbench (the thread menu) stays the manual fallback.
 */
import type { ApiResult } from "../api/client";
import type { ChatApi } from "../chat/api";
import { conversationMarkdown } from "../chat/thread-copy";

export const KAIJU_AGENT_KEY = "kaiju";
export const SOURCE_FILE = "source-conversation.md";

export const skillPrompt = (title: string) =>
  [
    `Use the skill-creator skill to turn the conversation in the attached ${SOURCE_FILE} (“${title}”) into a reusable skill.`,
    "Take the steps, tools, corrections and formats from it, ask me only about the gaps,",
    "and build the skill under /workspace/skills/<name>/. When it passes validation, save it to my Workbench as a draft.",
  ].join(" ");

/** The request in the current conversation (KOBE-962): its history is the source. */
export const IN_THREAD_SKILL_PROMPT = [
  "Use the skill-creator skill to turn this conversation into a reusable skill.",
  "Take the steps, tools, corrections and formats from it and ask me only about the gaps.",
  "Start my skill draft as soon as you know its name and description, so I can follow and edit it in the skill builder.",
].join(" ");

/**
 * `/skill` in the member's own conversation: the request goes into this thread's composer (shown
 * at once when it is open, else when it opens). Nothing is sent.
 */
export function startSkillInThread(
  deps: {
    readonly prefill: (threadId: string, text: string) => void;
  },
  threadId: string,
): void {
  deps.prefill(threadId, IN_THREAD_SKILL_PROMPT);
}

const failed = (message: string): ApiResult<never> => ({
  ok: false,
  error: { status: 0, code: "client_error", message },
});

export interface FromConversationDeps {
  readonly api: ChatApi;
  /** Attaches a file to the thread's composer draft (it uploads at once, as a picked file). */
  readonly attach: (threadId: string, file: File) => void;
  /** Puts text in the thread's composer, for when it opens. */
  readonly prefill: (threadId: string, text: string) => void;
}

/** Makes the Workbench conversation, its composer ready to send; the new thread's id. */
export async function startSkillFromConversation(
  deps: FromConversationDeps,
  source: { readonly threadId: string; readonly title: string },
): Promise<ApiResult<{ readonly threadId: string }>> {
  const { api } = deps;
  const copied = await conversationMarkdown(api, source.threadId, source.title);
  if (!copied.ok) return copied;
  const agents = await api.runnableAgents();
  if (!agents.ok) return agents;
  const kaiju = agents.data.find((a) => a.galleryKey === KAIJU_AGENT_KEY);
  if (!kaiju)
    return failed("The Kaiju agent isn't available in this team, so skill-creator can't run.");
  const thread = await api.createThread(`Skill from: ${source.title}`.slice(0, 200), null, {
    agentId: kaiju.id,
    test: false,
  });
  if (!thread.ok) return thread;
  const threadId = thread.data.threadId;
  const file = new File([copied.data.markdown], SOURCE_FILE, { type: "text/markdown" });
  deps.attach(threadId, file);
  deps.prefill(threadId, skillPrompt(source.title));
  return { ok: true, status: 201, data: { threadId } };
}
