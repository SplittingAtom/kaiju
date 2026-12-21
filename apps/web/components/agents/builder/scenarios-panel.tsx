"use client";

import { useEffect, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  createScenario,
  deleteScenario,
  listScenarioRuns,
  listScenarios,
  scenarioFromThread,
  untilMessageStored,
  updateScenario,
  type AgentScenario,
  type ScenarioInput,
  type ScenarioList,
  type ScenarioRun,
  type ScenarioRunTarget,
} from "../../../lib/agents/scenarios-api";
import { ErrorNotice } from "../../admin/error-notice";
import { Button, Checkbox, Section, useConfirm } from "../../ui/console";
import { ScenarioEstimateConfirm, runTargetLabel } from "./scenario-estimate";
import { ScenarioForm } from "./scenario-form";
import { ScenarioRunView, runSummary } from "./scenario-run-view";

type Editing =
  | { readonly kind: "new"; readonly initial: ScenarioInput; readonly heading: string }
  | { readonly kind: "edit"; readonly scenario: AgentScenario };

const BLANK: ScenarioInput = { title: "", prompt: "", expected: null };

/** The agent the panel tests: its id, current draft revision and published version. */
export interface ScenarioAgent {
  readonly id: string;
  readonly revision: number;
  readonly currentVersion: number | null;
}

/**
 * Scenarios (KOBE-1039, spec 5.7, AB-6, AB-20, AB-21) in the Test section: the agent's saved test
 * requests (up to 25, the agent's own, not a version's), added, edited and removed here (each
 * change is a draft revision, so Undo puts them back), or saved from the test chat's last message.
 * **Run** one or **Run all**, optionally **Compare with vN** (each scenario also runs on the
 * published version, side by side): an estimate first, nothing spent until **Run**. Recent runs
 * stay listed with the revision they tested.
 */
export function ScenariosPanel({
  teamId,
  agent,
  viewerId,
  testThreadId,
}: {
  readonly teamId: string;
  readonly agent: ScenarioAgent;
  readonly viewerId: string;
  /** The open test chat's conversation (Save as scenario), if any. */
  readonly testThreadId: string | null;
}) {
  const [list, setList] = useState<ScenarioList | null>(null);
  const [runs, setRuns] = useState<readonly ScenarioRun[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [pending, setPending] = useState(false);
  const [asking, setAsking] = useState(false);
  const [compare, setCompare] = useState(false);
  const [target, setTarget] = useState<ScenarioRunTarget | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [runsRead, setRunsRead] = useState(0);
  const [confirm, confirmDialog] = useConfirm();

  // The draft's revision moves with every scenario change (and Undo): read the list again.
  useEffect(() => {
    let live = true;
    void listScenarios(teamId, agent.id).then((res) => {
      if (!live) return;
      if (res.ok) setList(res.data);
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [teamId, agent.id, agent.revision]);
  useEffect(() => {
    let live = true;
    void listScenarioRuns(teamId, agent.id).then((res) => {
      if (live && res.ok) setRuns(res.data);
    });
    return () => {
      live = false;
    };
  }, [teamId, agent.id, runsRead]);

  const scenarios = list?.scenarios ?? [];
  const full = list !== null && scenarios.length >= list.max;
  const canEdit = list?.canEdit === true;
  const version = agent.currentVersion;
  const compareVersion = compare && version !== null ? version : undefined;

  const reload = async () => {
    const res = await listScenarios(teamId, agent.id);
    if (res.ok) setList(res.data);
  };

  const save = async (input: ScenarioInput) => {
    if (!editing) return;
    setPending(true);
    const res =
      editing.kind === "new"
        ? await createScenario(teamId, agent.id, input)
        : await updateScenario(teamId, agent.id, editing.scenario.id, input);
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setEditing(null);
    await reload();
  };

  const remove = async (s: AgentScenario, trigger: HTMLElement) => {
    const yes = await confirm(
      { title: `Remove scenario “${s.title}”?`, confirmLabel: "Remove", tone: "danger" },
      trigger,
    );
    if (!yes) return;
    const res = await deleteScenario(teamId, agent.id, s.id);
    if (!res.ok) setError(res.error);
    else await reload();
  };

  const fromTestChat = async () => {
    if (!testThreadId) return;
    setAsking(true);
    const res = await untilMessageStored(() => scenarioFromThread(teamId, agent.id, testThreadId));
    setAsking(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setEditing({
      kind: "new",
      initial: res.data.scenario,
      heading: "Save as scenario (from your last test message)",
    });
  };

  const runOf = (ids: readonly string[] | undefined) =>
    setTarget({ ...(ids ? { scenarioIds: ids } : {}), compareVersion });

  return (
    <Section
      id="agent-scenarios-heading"
      title="Scenarios"
      level={3}
      description="Saved test requests, with what a good answer does. Run them on the draft, or side by side with the published version."
    >
      {error && <ErrorNotice error={error} />}
      {list === null && !error && <p role="status">Loading scenarios…</p>}
      {list !== null && scenarios.length === 0 && (
        <p className="text-sm text-console-muted">
          No scenarios yet. Add one, or save your last message in the test chat as one.
        </p>
      )}
      {scenarios.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {scenarios.map((s) => (
            <li key={s.id} className="rounded-md border border-console-border p-2 text-sm">
              <p className="m-0 font-medium">{s.title}</p>
              <p className="m-0 line-clamp-2 whitespace-pre-wrap">{s.prompt}</p>
              {s.expected && <p className="m-0 text-console-muted">Expected: {s.expected}</p>}
              {canEdit && (
                <div className="mt-1 flex flex-wrap gap-2">
                  <Button size="sm" aria-label={`Run: ${s.title}`} onClick={() => runOf([s.id])}>
                    Run
                  </Button>
                  <Button
                    size="sm"
                    aria-label={`Edit: ${s.title}`}
                    onClick={() => setEditing({ kind: "edit", scenario: s })}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    aria-label={`Remove: ${s.title}`}
                    onClick={(e) => void remove(s, e.currentTarget)}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <ScenarioForm
          key={editing.kind === "edit" ? editing.scenario.id : editing.heading}
          heading={
            editing.kind === "edit" ? `Edit scenario “${editing.scenario.title}”` : editing.heading
          }
          initial={editing.kind === "edit" ? editing.scenario : editing.initial}
          pending={pending}
          onSave={(input) => void save(input)}
          onCancel={() => setEditing(null)}
        />
      )}
      {canEdit && (
        <div className="my-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={full}
            onClick={() => setEditing({ kind: "new", initial: BLANK, heading: "New scenario" })}
          >
            Add scenario
          </Button>
          {testThreadId !== null && (
            <Button size="sm" disabled={full || asking} onClick={() => void fromTestChat()}>
              Save test message as scenario
            </Button>
          )}
          {scenarios.length > 0 && (
            <Button size="sm" variant="primary" onClick={() => runOf(undefined)}>
              Run all
            </Button>
          )}
          {version !== null && scenarios.length > 0 && (
            <Checkbox
              label={`Compare with v${version}`}
              checked={compare}
              onChange={(e) => setCompare(e.target.checked)}
            />
          )}
          {full && (
            <span className="text-sm text-console-muted">
              {list?.max} scenarios is the most an agent has. Remove one to add another.
            </span>
          )}
        </div>
      )}
      {target && (
        <ScenarioEstimateConfirm
          key={JSON.stringify(target)}
          teamId={teamId}
          agentId={agent.id}
          target={target}
          label={runTargetLabel(target, scenarios.length)}
          onCancel={() => setTarget(null)}
          onStarted={(id) => {
            setTarget(null);
            setShown(id);
            setRunsRead((n) => n + 1);
          }}
        />
      )}
      {shown && (
        <ScenarioRunView
          key={shown}
          teamId={teamId}
          agentId={agent.id}
          runId={shown}
          viewerId={viewerId}
          onClose={() => setShown(null)}
          onSettled={() => setRunsRead((n) => n + 1)}
        />
      )}
      {runs.length > 0 && (
        <details className="my-2 text-sm">
          <summary>Recent runs ({runs.length})</summary>
          <ul className="m-0 ps-4">
            {runs.slice(0, 10).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="cursor-pointer border-0 bg-transparent p-0 text-start text-console-accent underline"
                  onClick={() => setShown(r.id)}
                >
                  {new Date(r.startedAt).toLocaleString()}
                  {r.draftRevision !== null ? `, revision ${r.draftRevision}` : ""}
                  {r.compareVersion !== null ? ` vs v${r.compareVersion}` : ""}
                </button>
                : {runSummary(r)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {confirmDialog}
    </Section>
  );
}
