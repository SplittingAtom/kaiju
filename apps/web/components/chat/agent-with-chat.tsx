"use client";

import { useAui } from "@assistant-ui/react";
import { useEffect, useRef, useState } from "react";
import { agentTabId, onAgentWithChatRequest } from "../../lib/agents/agent-tabs";
import { startAgentWithChat } from "../../lib/agents/from-conversation";
import { openTab, readTabs, tabsKey, writeTabs } from "../../lib/chat/artifact-tabs";
import { IconAction } from "../shell/icon-action";
import { useChatSession } from "./kaiju-runtime";
import styles from "./chat.module.css";

/**
 * The workspace's side of "Build with chat" and "Edit beside chat" (KOBE-1035, spec 5.4): a page
 * in the panel over the chat asks with `requestAgentWithChat`; here a new conversation with the
 * Kaiju agent starts, its composer holds the request (not sent), the agent's builder tab is
 * remembered with it (so it shows beside the conversation), and the conversation opens. A failure
 * (no Kaiju agent in this Workspace, a refused create) is said here.
 */
export function AgentWithChatRequests() {
  const aui = useAui();
  const session = useChatSession();
  const [failed, setFailed] = useState<string | null>(null);
  const deps = useRef({ aui, session });
  deps.current = { aui, session };
  useEffect(
    () =>
      onAgentWithChatRequest((request) => {
        const { aui: a, session: s } = deps.current;
        setFailed(null);
        void startAgentWithChat(
          {
            api: s.api,
            prefill: (thread, text) => s.setComposerDraft(thread, text),
            openTab: (thread, agentId) => {
              const key = tabsKey(s.teamId, thread);
              writeTabs(key, openTab(readTabs(key), agentTabId(agentId)));
            },
          },
          request,
        ).then((res) => {
          if (!res.ok) {
            setFailed(res.error.message);
            return;
          }
          s.threadCreated();
          a.threads.switchToThread(res.data.threadId);
        });
      }),
    [],
  );
  if (failed === null) return null;
  return (
    <div className={styles.noteBanner} role="alert">
      <p>Couldn&apos;t start a conversation to build the agent: {failed}</p>
      <IconAction
        command="dismiss-notice"
        label="Dismiss notice"
        size="sm"
        className="shrink-0"
        onClick={() => setFailed(null)}
      />
    </div>
  );
}
