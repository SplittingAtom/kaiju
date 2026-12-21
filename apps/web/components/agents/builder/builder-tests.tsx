"use client";

import type { AgentDetail } from "../../../lib/admin/api/team/agent-builder";
import { DryRunPanel } from "./dry-run-panel";
import { OrbitPanel } from "./orbit-panel";
import { ScenariosPanel } from "./scenarios-panel";

/**
 * The Test section's builder tests (KOBE-1039, spec 5.3, 5.7, 5.8, AB-6), below the test chat, for
 * whoever may edit the agent (team and personal agents): Scenarios (list, edit, Run with the
 * estimate, Compare with the published version) and the Dry run.
 */
export function BuilderTests({
  teamId,
  agent,
  viewerId,
  dirty,
  testThreadId,
  orbit,
}: {
  readonly teamId: string;
  readonly agent: AgentDetail;
  readonly viewerId: string;
  readonly dirty: boolean;
  readonly testThreadId: string | null;
  /** Orbit for the next version (AGB-4); its actions open Publish…. */
  readonly orbit: {
    readonly evaluating: boolean;
    readonly canPublish: boolean;
    readonly onPublish: () => void;
  };
}) {
  return (
    <>
      <ScenariosPanel
        teamId={teamId}
        agent={{ id: agent.id, revision: agent.revision, currentVersion: agent.currentVersion }}
        viewerId={viewerId}
        testThreadId={testThreadId}
      />
      <DryRunPanel teamId={teamId} agentId={agent.id} dirty={dirty} />
      <OrbitPanel
        teamId={teamId}
        agentId={agent.id}
        revision={agent.revision}
        dirty={dirty}
        {...orbit}
      />
    </>
  );
}
