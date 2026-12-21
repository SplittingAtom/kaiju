"use client";

import { useEffect, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import {
  cancelScenarioRun,
  getScenarioRun,
  runOpen,
  type ScenarioResult,
  type ScenarioRun,
  type ScenarioRunDetail,
} from "../../../lib/agents/scenarios-api";
import { ErrorNotice } from "../../admin/error-notice";
import { Button } from "../../ui/console";

/** How often an open run is read again. */
export const RUN_POLL_MS = 3000;

const STATUS_LABEL: Readonly<Record<ScenarioRun["status"], string>> = {
  queued: "Queued",
  running: "Running",
  completed: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
  budget_stopped: "Stopped: budget reached",
};

const TOOL_OUTCOME: Readonly<Record<ScenarioResult["toolCalls"][number]["outcome"], string>> = {
  allowed: "ran",
  denied: "refused by policy",
  skipped: "skipped (would change something outside the sandbox, or would ask)",
};

const usd = (x: number | null) =>
  x === null ? "cost unknown" : `$${x < 0.01 ? x.toFixed(4) : x.toFixed(2)}`;

/** A run's summary line: status, progress or pass/fail counts and cost. */
export function runSummary(run: ScenarioRun): string {
  const status = STATUS_LABEL[run.status];
  if (runOpen(run.status)) return `${status}: ${run.progress.done} of ${run.progress.total} done`;
  if (!run.totals) return run.failure?.message ? `${status}: ${run.failure.message}` : status;
  const t = run.totals;
  return `${status}: ${t.passed} passed, ${t.failed} failed${t.errors > 0 ? `, ${t.errors} errors` : ""} · ${usd(t.costUsd)}`;
}

/** One side of one scenario: verdict, reply, tools and cost. */
function ResultCell({
  result,
  heading,
}: {
  readonly result: ScenarioResult | undefined;
  readonly heading: string;
}) {
  if (!result) return null;
  const done = result.state === "done";
  const verdict =
    result.verdict === "pass"
      ? "Pass"
      : result.verdict === "fail"
        ? "Fail"
        : done
          ? result.outcome === "completed"
            ? "No expected behaviour: not graded"
            : `Did not finish (${(result.outcome ?? "error").replaceAll("_", " ")})`
          : "Waiting…";
  return (
    <div className="min-w-0 rounded-md border border-console-border p-2 text-sm">
      <p className="m-0 font-medium">
        {heading}: {verdict}
      </p>
      {result.verdictReason && <p className="m-0">{result.verdictReason}</p>}
      {result.toolCalls.length > 0 && (
        <ul className="m-0 my-1 ps-4">
          {result.toolCalls.map((t, i) => (
            <li key={`${t.tool}:${i}`}>
              {t.tool}: {TOOL_OUTCOME[t.outcome]}
              {t.reason ? ` (${t.reason})` : ""}
            </li>
          ))}
        </ul>
      )}
      {result.reply !== null && (
        <details>
          <summary>Reply</summary>
          <p className="m-0 max-h-48 overflow-auto whitespace-pre-wrap">{result.reply}</p>
        </details>
      )}
      {done && (
        <p className="m-0 text-console-muted">
          {(result.tokensIn ?? 0) + (result.tokensOut ?? 0)} tokens ·{" "}
          {usd(result.costUsd === null ? null : result.costUsd + (result.judgeCostUsd ?? 0))}
        </p>
      )}
    </div>
  );
}

/**
 * One scenario run (spec 5.7, AB-6, AB-21): its status while it goes (read again every few
 * seconds), then per scenario the draft's result and, for **Compare with vN**, the published
 * version's beside it: verdict with the judge's reason, tools called with their outcomes, the
 * reply, tokens and cost. Each side names the revision or version it really ran on. The member
 * who started it may cancel it.
 */
export function ScenarioRunView({
  teamId,
  agentId,
  runId,
  viewerId,
  onClose,
  onSettled,
  pollMs = RUN_POLL_MS,
}: {
  readonly teamId: string;
  readonly agentId: string;
  readonly runId: string;
  readonly viewerId: string;
  readonly onClose: () => void;
  /** The run finished (the list of runs reads again). */
  readonly onSettled?: (() => void) | undefined;
  readonly pollMs?: number;
}) {
  const [detail, setDetail] = useState<ScenarioRunDetail | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [reads, setReads] = useState(0);
  const open = detail === null || runOpen(detail.run.status);
  useEffect(() => {
    let live = true;
    void getScenarioRun(teamId, agentId, runId).then((res) => {
      if (!live) return;
      if (res.ok) {
        setDetail(res.data);
        setError(null);
      } else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [teamId, agentId, runId, reads]);
  useEffect(() => {
    // A failed read (a blip) is shown and tried again on the next tick; a gone run is not.
    if (!open || error?.status === 404 || error?.status === 403) return;
    const id = setTimeout(() => setReads((n) => n + 1), pollMs);
    return () => clearTimeout(id);
  }, [open, error, reads, pollMs]);
  const settled = detail !== null && !runOpen(detail.run.status);
  useEffect(() => {
    if (settled) onSettled?.();
    // Once per run: onSettled is the parent's reload.
  }, [settled]);

  const cancel = async () => {
    const res = await cancelScenarioRun(teamId, agentId, runId);
    if (!res.ok) setError(res.error);
    setReads((n) => n + 1);
  };

  const run = detail?.run;
  const compare = run?.compareVersion ?? null;
  return (
    <section
      aria-label="Scenario run results"
      className="my-3 rounded-md border border-console-border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="m-0 flex-1 text-sm font-medium">
          {run ? runSummary(run) : "Loading the run…"}
        </p>
        {run && runOpen(run.status) && run.requestedBy === viewerId && (
          <Button size="sm" onClick={() => void cancel()}>
            Cancel run
          </Button>
        )}
        <Button size="sm" onClick={onClose}>
          Close results
        </Button>
      </div>
      {error && <ErrorNotice error={error} />}
      {detail?.draft.changedSince && (
        <p className="m-0 text-sm text-console-muted">
          The draft changed since this run started (it ran on revision {run?.draftRevision}).
        </p>
      )}
      {run?.scenarios.map((s) => {
        const of = (side: ScenarioResult["side"]) =>
          detail?.results.find((r) => r.scenarioId === s.id && r.side === side);
        const draft = of("draft");
        return (
          <div key={s.id} className="mt-3">
            <h4 className="m-0 mb-1 text-sm font-semibold">{s.title}</h4>
            <div className={compare === null ? "grid gap-2" : "grid gap-2 sm:grid-cols-2"}>
              <ResultCell
                result={draft}
                heading={`Draft${draft?.tested ? ` (revision ${draft.tested})` : ""}`}
              />
              {compare !== null && <ResultCell result={of("version")} heading={`v${compare}`} />}
            </div>
          </div>
        );
      })}
    </section>
  );
}
