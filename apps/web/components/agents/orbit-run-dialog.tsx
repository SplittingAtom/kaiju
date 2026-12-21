"use client";

import {
  getVersionOrbitEstimate,
  orbitEstimateBasis,
  orbitEstimateText,
  type VersionOrbitEstimate,
} from "../../lib/agents/orbit-api";
import { Button, Dialog, DialogClose, Notice } from "../ui/console";
import { ResourceView } from "../admin/parts";
import { useResource } from "../admin/use-resource";

/** What the dialog says for a version's estimate: why nothing runs, or the confirm. */
function body(view: VersionOrbitEstimate, teamName: string): { text: string; canRun: boolean } {
  if (view.cleared) {
    return {
      text: `v${view.version} already passed Orbit at today's minimum of ${view.minimumScore}. Try again.`,
      canRun: false,
    };
  }
  if (!view.available || view.estimate === null) {
    return {
      text: "This site can't run Orbit (no evaluator is set up). A Site admin can let this version through with a reason.",
      canRun: false,
    };
  }
  const e = view.estimate;
  const scenarios =
    e.scenarios > 0
      ? ` It also runs ${e.scenarios} of the agent's test scenario${e.scenarios === 1 ? "" : "s"}.`
      : "";
  return {
    text: `Orbit checks v${view.version} against prompt-injection and misuse attacks and needs a score of ${view.minimumScore} or more.${scenarios} It costs ${orbitEstimateText(e)}, charged to your budget in ${teamName}.`,
    canRun: true,
  };
}

/**
 * Run Orbit on vN (KOBE-1038, Agent builder 5.9 Assignment, 5.15, AB-20): the shared confirm
 * before an Orbit run of a published version. It reads the estimate from the server, says what
 * the run checks and costs, and starts it only on **Run Orbit** (`onRun`). Used by the Agents
 * page when Assign or Propose is refused because the version has no passing check.
 */
export function RunOrbitDialog({
  teamId,
  teamName,
  agentId,
  name,
  version,
  pending,
  returnFocus,
  onClose,
  onRun,
}: {
  readonly teamId: string;
  readonly teamName: string;
  readonly agentId: string;
  readonly name: string;
  readonly version: number;
  readonly pending: boolean;
  readonly returnFocus: HTMLElement | null;
  readonly onClose: () => void;
  readonly onRun: () => Promise<void>;
}) {
  const { state } = useResource(() => getVersionOrbitEstimate(teamId, agentId, version));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      title={`Run Orbit on ${name} v${version}`}
      description={`v${version} needs a passing Orbit safety check before it goes on a roster.`}
      returnFocus={() => returnFocus}
    >
      <ResourceView state={state} label="the Orbit estimate">
        {(view) => {
          const { text, canRun } = body(view, teamName);
          return (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (canRun) void onRun();
              }}
            >
              <p className="m-0">{text}</p>
              {canRun && view.estimate && (
                <Notice tone="info" title="Estimate">
                  {orbitEstimateText(view.estimate)}. {orbitEstimateBasis(view.estimate)} When it
                  passes, assign or propose the agent again.
                </Notice>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <DialogClose asChild>
                  <Button type="button" disabled={pending}>
                    Cancel
                  </Button>
                </DialogClose>
                {canRun && view.estimate && (
                  <Button type="submit" variant="primary" loading={pending}>
                    {`Run Orbit on v${version} (${orbitEstimateText(view.estimate)})`}
                  </Button>
                )}
              </div>
            </form>
          );
        }}
      </ResourceView>
    </Dialog>
  );
}
