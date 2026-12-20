"use client";

import { useAui } from "@assistant-ui/react";
import {
  startAgentConversation,
  startAgentInThread,
  type AgentRequestKind,
} from "../../lib/agents/from-conversation";
import type { MenuBindings } from "../../lib/shell/menu";
import { useChatSession, useKaijuExtras } from "./kaiju-runtime";
import type { Notice } from "./use-thread-menu";

/**
 * The thread menu's agent actions (KOBE-1034, agent builder 5.4): "Build an agent" (`/agent`) and
 * "Make an agent from this conversation" put the request to agent-creator in this conversation's
 * composer (sent by the member, as `/skill`); for a conversation the member can only read, they
 * open a new conversation with the Kaiju agent and the interview request in its composer.
 */
export function useAgentMenu(input: {
  readonly threadId: string | undefined;
  readonly title: string;
  /** The member can only read this conversation: then a new one opens. */
  readonly readOnly?: boolean;
  readonly notify: (notice: Notice) => void;
}): MenuBindings {
  const aui = useAui();
  const session = useChatSession();
  const shownThreadId = useKaijuExtras()?.state.threadId ?? undefined;
  const { threadId, title, notify } = input;
  if (threadId === undefined) return {};

  const here = (kind: AgentRequestKind) => {
    startAgentInThread(
      {
        prefill: (thread, text) => {
          if (thread === shownThreadId) aui.composer.setText(text);
          else {
            session.setComposerDraft(thread, text);
            aui.threads.switchToThread(thread);
          }
        },
      },
      threadId,
      kind,
    );
    notify({
      short: "Agent request ready",
      full: "The request to agent-creator is in the composer: review it and send it. Your agent draft opens beside the chat once it is saved.",
    });
  };

  const start = (kind: AgentRequestKind) => () => {
    if (input.readOnly !== true) {
      here(kind);
      return;
    }
    notify({ short: "Starting…", full: "Starting a conversation to build an agent." });
    void startAgentConversation(
      { api: session.api, prefill: (thread, text) => session.setComposerDraft(thread, text) },
      { title },
    ).then((res) => {
      if (!res.ok) {
        notify({ short: "Not started", full: res.error.message });
        return;
      }
      session.threadCreated();
      aui.threads.switchToThread(res.data.threadId);
      notify({
        short: "Agent conversation",
        full: "Opened a conversation for agent-creator: review the request and send it.",
      });
    });
  };

  return {
    "agent-in-thread": { onSelect: start("interview") },
    "agent-from-thread": { onSelect: start("conversation") },
  };
}
