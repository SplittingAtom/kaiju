"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  estimateScenarios,
  scenarioEstimateText,
  startScenarioRun,
  type ScenarioEstimateView,
  type ScenarioRunTarget,
} from "../../../lib/agents/scenarios-api";
import { ErrorNotice } from "../../admin/error-notice";
import { Button } from "../../ui/console";

/** What a scenario run is about to do, in words. */
export function runTargetLabel(target: ScenarioRunTarget, count: number): string {
  const what =
    target.scenarioIds === undefined
      ? `all ${count} ${count === 1 ? "scenario" : "scenarios"}`
      : target.scenarioIds.length === 1
        ? "1 scenario"
        : `${target.scenarioIds.length} scenarios`;
  return target.compareVersion === undefined
    ? `Run ${what} on the draft`
    : `Run ${what} on the draft and on v${target.compareVersion}, side by side`;
}

type State =
  | { readonly kind: "estimating" }
  | { readonly kind: "ready"; readonly view: ScenarioEstimateView; readonly stale: boolean }
  | { readonly kind: "starting"; readonly view: ScenarioEstimateView }
  | { readonly kind: "failed"; readonly error: ApiError };

/**
 * The estimate before a scenario run and its **Run** (spec 5.7, AB-20): nothing is spent until the
 * member clicks Run, and what runs is what was estimated (the draft revision and execution count
 * go back with it; a draft that moved on since is refused and the new estimate shows here).
 */
export function ScenarioEstimateConfirm({
  teamId,
  agentId,
  target,
  label,
  onStarted,
  onCancel,
}: {
  readonly teamId: string;
  readonly agentId: string;
  readonly target: ScenarioRunTarget;
  /** What will run ("Run all 3 scenarios on the draft"). */
  readonly label: string;
  readonly onStarted: (runId: string) => void;
  readonly onCancel?: (() => void) | undefined;
}) {
  const [state, setState] = useState<State>({ kind: "estimating" });
  const [reads, setReads] = useState(0);
  const runButton = useRef<HTMLButtonElement>(null);
  const key = JSON.stringify(target);
  useEffect(() => {
    let live = true;
    const stale = reads > 0;
    void estimateScenarios(teamId, agentId, JSON.parse(key) as ScenarioRunTarget).then((res) => {
      if (!live) return;
      setState(
        res.ok ? { kind: "ready", view: res.data, stale } : { kind: "failed", error: res.error },
      );
    });
    return () => {
      live = false;
    };
  }, [teamId, agentId, key, reads]);
  useEffect(() => {
    if (state.kind === "ready") runButton.current?.focus();
  }, [state.kind]);

  const run = async (view: ScenarioEstimateView) => {
    setState({ kind: "starting", view });
    const res = await startScenarioRun(teamId, agentId, target, view);
    if (res.ok) onStarted(res.data.scenarioRunId);
    else if (res.error.code === "estimate_stale") setReads((n) => n + 1);
    else setState({ kind: "failed", error: res.error });
  };

  const view = state.kind === "ready" || state.kind === "starting" ? state.view : null;
  return (
    <div
      role="group"
      aria-label="Scenario run estimate"
      className="my-3 rounded-md border border-console-border p-3"
    >
      <p className="m-0 text-sm font-medium">{label}</p>
      {state.kind === "estimating" && (
        <p role="status" className="m-0 text-sm">
          Estimating…
        </p>
      )}
      {view && (
        <>
          <p className="m-0 text-sm">{scenarioEstimateText(view.estimate)}</p>
          <p className="m-0 text-sm text-console-muted">
            Charged to your budget in this Workspace. Each scenario runs unattended in its own
            sandbox: anything that would ask, and connector tools that write, are skipped.
          </p>
          {view.blocked && (
            <p role="alert" className="m-0 text-sm text-console-danger">
              {view.blocked.message}
            </p>
          )}
          {state.kind === "ready" && state.stale && (
            <p role="alert" className="m-0 text-sm">
              The agent or its scenarios changed since the estimate. Review the new estimate and
              click Run again.
            </p>
          )}
        </>
      )}
      {state.kind === "failed" && <ErrorNotice error={state.error} />}
      <div className="mt-2 flex flex-wrap gap-2">
        {view && (
          <Button
            ref={runButton}
            size="sm"
            variant="primary"
            disabled={state.kind === "starting" || view.blocked !== null}
            onClick={() => void run(view)}
          >
            {state.kind === "starting" ? "Starting…" : "Run"}
          </Button>
        )}
        {onCancel && (
          <Button size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}
