"use client";

import { ListChecksIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { getTeamAgent } from "../../lib/admin/api/team/agent-builder";
import {
  estimateScenarios,
  scenarioEstimateText,
  startScenarioRun,
  type ScenarioEstimateView,
  type ScenarioRunTarget,
} from "../../lib/agents/scenarios-api";
import { Button } from "../ui/button";
import { useArtifactPanel } from "./artifact-state";
import { ChatSessionContext } from "./kaiju-runtime";
import { useThreadReadOnly } from "./use-thread-read-only";
import styles from "./chat.module.css";

/** `run_agent_scenarios` (KOBE-1034): the agent's tool name. It only ever estimates. */
export const RUN_AGENT_SCENARIOS_TOOL = "run_agent_scenarios";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The call's agent, scenarios and compare flag, as the agent asked (the server checks again). */
export function scenarioCallOf(args: unknown):
  | {
      readonly agentId: string;
      readonly scenarioIds?: readonly string[];
      readonly compare: boolean;
    }
  | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const { agent_id: agentId, scenario_ids: ids, compare } = args as Record<string, unknown>;
  if (typeof agentId !== "string" || !UUID.test(agentId)) return undefined;
  const scenarioIds = Array.isArray(ids)
    ? ids.filter((i): i is string => typeof i === "string" && UUID.test(i))
    : undefined;
  return {
    agentId,
    ...(scenarioIds && scenarioIds.length > 0 ? { scenarioIds } : {}),
    compare: compare === true,
  };
}

type State =
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready" | "starting" | "started";
      readonly name: string;
      readonly target: ScenarioRunTarget;
      readonly view: ScenarioEstimateView;
      readonly stale: boolean;
    }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The card under a `run_agent_scenarios` call (KOBE-1039, spec 5.6, 5.7, AB-20): the agent only
 * asks; the member runs, here, after reading the estimate. The agent's name, its published
 * version and the estimate are read from the server for the member (never taken from the tool
 * result), so what they confirm is what runs, charged to their budget. Results show in the
 * builder's Test section (**Open beside chat**). A reader of a shared conversation sees no Run.
 */
export function ScenarioRunCard({
  args,
  done,
}: {
  readonly args: unknown;
  readonly done: boolean;
}) {
  const teamId = useContext(ChatSessionContext)?.teamId;
  const panel = useArtifactPanel();
  const readOnly = useThreadReadOnly();
  const call = scenarioCallOf(args);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [reads, setReads] = useState(0);
  const key = call ? JSON.stringify(call) : "";
  useEffect(() => {
    if (!done || !teamId || key === "") return;
    let live = true;
    const c = JSON.parse(key) as NonNullable<ReturnType<typeof scenarioCallOf>>;
    void (async () => {
      const agent = await getTeamAgent(teamId, c.agentId);
      if (!agent.ok) {
        if (live) setState({ kind: "failed", message: agent.error.message });
        return;
      }
      const version = agent.data.agent.currentVersion;
      const target: ScenarioRunTarget = {
        ...(c.scenarioIds ? { scenarioIds: c.scenarioIds } : {}),
        ...(c.compare && version !== null ? { compareVersion: version } : {}),
      };
      const estimate = await estimateScenarios(teamId, c.agentId, target);
      if (!live) return;
      if (!estimate.ok) setState({ kind: "failed", message: estimate.error.message });
      else
        setState({
          kind: "ready",
          name: agent.data.agent.name,
          target,
          view: estimate.data,
          stale: reads > 0,
        });
    })();
    return () => {
      live = false;
    };
  }, [done, teamId, key, reads]);
  if (!done || !call || !teamId || state.kind === "loading") return null;
  if (state.kind === "failed")
    return (
      <p className={styles.notice} role="note">
        The scenario run can&apos;t be prepared: {state.message}
      </p>
    );
  const run = async () => {
    setState({ ...state, kind: "starting" });
    const res = await startScenarioRun(teamId, call.agentId, state.target, state.view);
    if (res.ok) setState({ ...state, kind: "started" });
    else if (res.error.code === "estimate_stale") setReads((n) => n + 1);
    else setState({ kind: "failed", message: res.error.message });
  };
  const { view, target } = state;
  const count = view.estimate.executions / (target.compareVersion === undefined ? 1 : 2);
  return (
    <div className={`${styles.fileCard} kaiju-panel`}>
      <ListChecksIcon aria-hidden className="size-4" />
      <div className={styles.fileInfo}>
        <span className={styles.fileName}>
          Run {count} {count === 1 ? "scenario" : "scenarios"} of {state.name}
          {target.compareVersion === undefined ? "" : ` (compared with v${target.compareVersion})`}
        </span>
        <span className={styles.fileMeta}>{scenarioEstimateText(view.estimate)}</span>
        {view.blocked && <span className={styles.fileMeta}>{view.blocked.message}</span>}
        {state.stale && state.kind === "ready" && (
          <span className={styles.fileMeta} role="alert">
            The agent changed since the estimate. Review the new estimate and click Run again.
          </span>
        )}
        {state.kind === "started" && (
          <span className={styles.fileMeta} role="status">
            Started. Results show in the builder&apos;s Test section.
          </span>
        )}
      </div>
      {!readOnly && state.kind !== "started" && (
        <Button
          size="sm"
          disabled={state.kind === "starting" || view.blocked !== null}
          onClick={() => void run()}
        >
          Run
        </Button>
      )}
      {!readOnly && state.kind === "started" && panel && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Open beside chat: ${state.name}`}
          onClick={() => panel.openAgent(call.agentId)}
        >
          Open beside chat
        </Button>
      )}
    </div>
  );
}
