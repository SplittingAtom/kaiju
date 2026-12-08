"use client";

import { cn } from "../../lib/utils";
import { AgentIconBadge } from "../agents/agent-icon";
import { useDraftAgentDangerous, useDraftAgentIcon, useDraftAgentName } from "./agent-picker";
import { DangerousChip } from "./dangerous-chip";
import { useKaijuExtras } from "./kaiju-runtime";

/**
 * The thread's agent as chips: its icon in a round chip, named by the agent (KOBE-901; the draft's
 * choice before the thread exists) and, when it can no longer run, Suspended or Archived. Fixed
 * once the conversation exists, on the line below the composer (KOBE-450; compact there), where
 * `icon={false}` leaves out the icon and keeps only the warnings (KOBE-941).
 */
export function AgentChips({
  compact = false,
  icon: withIcon = true,
}: { readonly compact?: boolean; readonly icon?: boolean } = {}) {
  const summary = useKaijuExtras()?.state.summary;
  const draftName = useDraftAgentName();
  const draftDangerous = useDraftAgentDangerous();
  const draftIcon = useDraftAgentIcon();
  // The draft's choice only before the thread exists: a started agentless thread has no agent
  // (KOBE-458: it showed the draft's default as if the thread had it).
  const name = summary ? (summary.agentName ?? null) : draftName;
  if (!name) return null;
  const icon = summary ? summary.agentIcon : draftIcon;
  const status = summary?.agentStatus;
  const dangerous = summary ? summary.agentDangerous === true : draftDangerous;
  return (
    <>
      {withIcon && (
        <AgentIconBadge
          data-kaiju-agent-chip
          icon={icon}
          name={name}
          className={compact ? "size-6 text-xs" : undefined}
        />
      )}
      {dangerous && <DangerousChip compact={compact} />}
      {(status === "suspended" || status === "archived") && (
        <span
          className={cn(
            "text-destructive border-destructive/40 inline-flex shrink-0 items-center rounded-full border px-2.5 text-xs",
            compact ? "h-6" : "h-7",
          )}
        >
          {status === "suspended" ? "Suspended" : "Archived"}
        </span>
      )}
    </>
  );
}
