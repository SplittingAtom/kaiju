"use client";

import type { ComponentProps } from "react";
import { requestAgentWithChat } from "../../../lib/agents/agent-tabs";
import { usePanelClose } from "../../shell/panel-close";
import { Button } from "../../ui/console";

/**
 * The agent builder's ways to the chat from a page over it (KOBE-1035, spec 5.4, AB-1, AB-5):
 * "Build with chat" on the Agents page starts a new conversation for agent-creator; "Edit beside
 * chat" on an agent's row menu and in its full editor starts one with that agent's builder tab
 * beside it (the same draft, no copy). The panel closes (asking first about unsaved edits). Only
 * inside the panel over the workspace, where there is a chat to start: null elsewhere.
 */
export function useAgentWithChat(): ((agent?: { id: string; name: string }) => void) | null {
  const close = usePanelClose();
  if (close === null) return null;
  return (agent) => {
    requestAgentWithChat(agent ? { agentId: agent.id, name: agent.name } : {});
    close();
  };
}

type ButtonProps = Omit<ComponentProps<typeof Button>, "onClick" | "children">;

export function BuildWithChat(props: ButtonProps) {
  const start = useAgentWithChat();
  if (start === null) return null;
  return (
    <Button {...props} onClick={() => start()}>
      Build with chat
    </Button>
  );
}

export function EditBesideChat({
  agent,
  ...props
}: { readonly agent: { readonly id: string; readonly name: string } } & ButtonProps) {
  const start = useAgentWithChat();
  if (start === null) return null;
  return (
    <Button {...props} onClick={() => start({ id: agent.id, name: agent.name })}>
      Edit beside chat
    </Button>
  );
}
