"use client";

import type { AgentDetail } from "../../../lib/admin/api/team/agent-builder";
import { useNavigate } from "../../shell/use-navigate";
import { Button } from "../../ui/console";

/** My schedules with New schedule open on this agent (KOBE-1035, spec 5.14, AB-19). */
export const scheduleAgentHref = (agentId: string): string =>
  `/me/schedules?agent=${encodeURIComponent(agentId)}`;

/**
 * "Schedule this agent" (once published): the existing New schedule panel opens with the agent
 * chosen; the member writes the prompt and saves as usual.
 */
export function ScheduleThisAgent({ agent }: { readonly agent: Pick<AgentDetail, "id"> }) {
  const navigate = useNavigate();
  return (
    <Button type="button" size="sm" onClick={() => navigate(scheduleAgentHref(agent.id))}>
      Schedule this agent
    </Button>
  );
}
