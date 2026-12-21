"use client";

import { useEffect, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { getPublishPlan, type PublishPlan } from "../../../lib/admin/api/team/agent-publish";
import { OrbitSection } from "../../admin/team/agent-builder/publish-plan-view";
import { Button } from "../../ui/console";
import { orbitEstimateText } from "../../../lib/agents/orbit-api";

/**
 * What the Test section offers for an Orbit status; every action goes through Publish…, which
 * shows the estimate again and sends the confirm (KOBE-1038, AB-20). A run's cost is in the label.
 */
export function orbitActions(plan: PublishPlan): readonly string[] {
  const s = plan.orbit.status;
  const e = plan.orbit.estimate;
  const cost = e ? ` (${orbitEstimateText(e)})` : "";
  return [
    ...(s === "needs_run" ? [`Run Orbit and publish…${cost}`] : []),
    ...(s === "below" ? [`Run Orbit again…${cost}`] : []),
    ...((s === "below" || s === "unavailable") && plan.canOverride ? ["Publish anyway…"] : []),
  ];
}

/**
 * Orbit in the Test section (KOBE-1039, spec 5.3, 5.9, AB-6, AB-7, AB-8): whether the next
 * version needs a fresh Orbit run and why, a fresh pass's score, or a result below the Site
 * minimum with the failing categories, scenarios and cases. Running Orbit on the draft and a Site
 * admin's **Publish anyway…** (with a reason, audited) happen in **Publish…** (AGB-4), which each
 * button here opens; the run in progress shows above as the safety evaluation. Read again when the
 * draft changes or an evaluation ends. The buttons name a run's estimate (KOBE-1038, AB-20).
 */
export function OrbitPanel({
  teamId,
  agentId,
  revision,
  evaluating,
  canPublish,
  dirty,
  onPublish,
}: {
  readonly teamId: string;
  readonly agentId: string;
  readonly revision: number;
  readonly evaluating: boolean;
  readonly canPublish: boolean;
  readonly dirty: boolean;
  readonly onPublish: () => void;
}) {
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    let live = true;
    void getPublishPlan(teamId, agentId).then((res) => {
      if (!live) return;
      if (res.ok) {
        setPlan(res.data);
        setError(null);
      } else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [teamId, agentId, revision, evaluating]);
  const actions = plan && canPublish ? orbitActions(plan) : [];
  return (
    <div className="my-4">
      {error && (
        <p className="m-0 text-sm text-console-muted">
          Couldn&apos;t check Orbit for the next version ({error.message}). Publish… still checks
          it.
        </p>
      )}
      {!plan && !error && <p role="status">Checking Orbit for the next version…</p>}
      {plan && <OrbitSection plan={plan} headingId="agent-test-orbit" />}
      {actions.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {actions.map((a) => (
            <Button key={a} size="sm" disabled={dirty || evaluating} onClick={onPublish}>
              {a}
            </Button>
          ))}
          {dirty && <span className="text-sm text-console-muted">Save your changes first.</span>}
        </div>
      )}
    </div>
  );
}
