"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import type { EventSourceFactory } from "../../lib/chat/stream";
import { evalHref } from "../../lib/skills/eval-href";
import { RUN_STATUS_TEXT, isOpen } from "../../lib/skills/eval-format";
import {
  estimateText,
  estimateVersionEval,
  getEvalRun,
  startVersionEval,
  type EvalEstimateView,
  type SkillEvalRun,
  type VersionSubject,
} from "../../lib/skills/evals-api";
import { STALLED_MESSAGE, useLiveEval } from "../../lib/skills/use-live-eval";
import { ErrorNotice } from "../admin/error-notice";
import { Button, Notice } from "../ui/console";

type Step =
  | { readonly kind: "idle" }
  | { readonly kind: "estimating" }
  | { readonly kind: "confirm"; readonly view: EvalEstimateView; readonly changed: boolean }
  | { readonly kind: "starting"; readonly view: EvalEstimateView }
  | { readonly kind: "running"; readonly id: string; readonly run: SkillEvalRun | null };

/**
 * Run evals of this version (KOBE-991): the full evals (with a no-skill baseline, as promotion
 * needs) of one saved version, with the estimate shown and confirmed first as in the builder, then
 * its progress until it ends. The Promote panel offers it when the version has no scorecard (or a
 * stale one) and re-checks once the run ends; Evals by version offers it for the latest version.
 */
export function VersionEvalRun({
  teamId,
  version,
  label = "Run evals of this version",
  onStarted,
  onFinished,
  eventSource,
}: {
  readonly teamId: string;
  readonly version: VersionSubject;
  readonly label?: string;
  /** Told the new eval's id once it started. */
  readonly onStarted?: (evalRunId: string) => void;
  /** Told the eval's last read once it is no longer queued or running. */
  readonly onFinished?: (run: SkillEvalRun) => void;
  /** Tests inject the event stream. */
  readonly eventSource?: EventSourceFactory | undefined;
}) {
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [error, setError] = useState<ApiError | null>(null);
  const [ended, setEnded] = useState<SkillEvalRun | null>(null);
  // A second click while a start is on its way does nothing (state may not have landed yet).
  const starting = useRef(false);
  const finishedRef = useRef(onFinished);
  /** The eval whose end was already reported. */
  const finished = useRef<string | null>(null);
  finishedRef.current = onFinished;

  const openIds =
    step.kind === "running" && (!step.run || isOpen(step.run.status)) ? [step.id] : [];
  /** Reads the eval once: progress while it is open, else its end (and onFinished). */
  async function read(id: string): Promise<boolean> {
    const res = await getEvalRun(teamId, id);
    if (!res.ok) return false;
    // The first read and a stream or poll read may both see the end: report it once.
    if (finished.current === id) return true;
    if (isOpen(res.data.status)) setStep({ kind: "running", id, run: res.data });
    else {
      finished.current = id;
      setStep({ kind: "idle" });
      setEnded(res.data);
      finishedRef.current?.(res.data);
    }
    return true;
  }
  const { stalled } = useLiveEval(
    openIds,
    () => (step.kind === "running" ? read(step.id) : Promise.resolve(true)),
    eventSource,
  );

  async function estimate(changed = false) {
    setError(null);
    setEnded(null);
    setStep({ kind: "estimating" });
    const res = await estimateVersionEval(teamId, version, "full");
    if (res.ok) setStep({ kind: "confirm", view: res.data, changed });
    else {
      setError(res.error);
      setStep({ kind: "idle" });
    }
  }

  async function start(view: EvalEstimateView) {
    if (starting.current) return;
    starting.current = true;
    setStep({ kind: "starting", view });
    try {
      const estimated =
        view.rev === undefined
          ? undefined
          : { rev: view.rev, executions: view.estimate.executions };
      const res = await startVersionEval(teamId, version, "full", estimated);
      if (res.ok) {
        setStep({ kind: "running", id: res.data.evalRunId, run: null });
        onStarted?.(res.data.evalRunId);
        // A first read: the stream only tells what happens from now on.
        void read(res.data.evalRunId);
      } else if (res.error.code === "estimate_stale") await estimate(true);
      else {
        setError(res.error);
        setStep({ kind: "idle" });
      }
    } finally {
      starting.current = false;
    }
  }

  return (
    <div className="my-2 flex flex-col gap-2" role="group" aria-label={label}>
      {(step.kind === "idle" || step.kind === "estimating") && (
        <div>
          <Button
            type="button"
            size="sm"
            disabled={step.kind === "estimating"}
            onClick={() => void estimate()}
          >
            {label}
          </Button>
        </div>
      )}
      {(step.kind === "confirm" || step.kind === "starting") && (
        <ConfirmRun
          view={step.view}
          changed={step.kind === "confirm" && step.changed}
          busy={step.kind === "starting"}
          onRun={() => void start(step.view)}
          onCancel={() => setStep({ kind: "idle" })}
        />
      )}
      {step.kind === "running" && (
        <p role="status" className="text-sm">
          Running the evals of this version
          {step.run ? ` (${step.run.progress.done} of ${step.run.progress.total})` : ""}.{" "}
          <Link href={evalHref(step.id)}>Open the eval</Link>
        </p>
      )}
      {stalled && (
        <Notice tone="warn">
          <p>{STALLED_MESSAGE}</p>
        </Notice>
      )}
      {ended && (
        <p role="status" className="text-sm">
          {ended.status === "completed"
            ? "The evals of this version finished."
            : `The evals of this version ended: ${RUN_STATUS_TEXT[ended.status]}.`}{" "}
          <Link href={evalHref(ended.id)}>Open the scorecard</Link>
        </p>
      )}
      {error && <ErrorNotice error={error} />}
    </div>
  );
}

function ConfirmRun({
  view,
  changed,
  busy,
  onRun,
  onCancel,
}: {
  readonly view: EvalEstimateView;
  readonly changed: boolean;
  readonly busy: boolean;
  readonly onRun: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <>
      <p className="text-sm" aria-label="Estimate">
        Full evals, with a no-skill baseline: {estimateText(view.estimate)}
        {view.runModel.fellBack && (
          <>
            {" "}
            · runs on {view.runModel.used}: the team hasn&apos;t enabled {view.runModel.requested}
          </>
        )}
      </p>
      {changed && (
        <p role="alert" className="text-sm">
          The suite changed since the estimate. Review the new estimate and click Run again.
        </p>
      )}
      {view.blocked ? (
        <Notice tone="error">
          <p>{view.blocked.message}</p>
        </Notice>
      ) : null}
      <div>
        {!view.blocked && (
          <Button type="button" variant="primary" size="sm" disabled={busy} onClick={onRun}>
            Run
          </Button>
        )}{" "}
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </>
  );
}
