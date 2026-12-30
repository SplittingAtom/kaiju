"use client";

import { ClockIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import {
  formatElapsed,
  phaseText,
  queuedMessages,
  runPhase,
  runStartedAt,
  steeringMode,
  type RunPhase,
  type SteeringMode,
} from "../../lib/chat/steering";
import { stopBinding } from "../../lib/chat/thread-commands";
import type { ThreadController } from "../../lib/chat/thread-controller";
import { currentRunId, isBusy, type ThreadState } from "../../lib/chat/thread-state";
import type { BudgetStatus } from "../../lib/admin/api/budgets";
import {
  useBudgetFinishing,
  useBudgetStopped,
  useElapsed,
  useThrottledText,
} from "../../lib/chat/use-steering";
import { cn } from "../../lib/utils";
import { IconAction } from "../shell/icon-action";
import { toneClass } from "../ui/status";
import { scrollToPendingApproval } from "./approval-card";
import { focusWaitingQuestion } from "./question-card";
import { Button } from "../ui/button";
import { AgentIconBadge } from "../agents/agent-icon";
import { useDraftAgentIcon, useDraftAgentName } from "./agent-picker";
import type { KaijuThreadExtras } from "./kaiju-runtime";
import { SteeringQueue } from "./steering-queue";
import { budgetBannerText } from "./run-notices";

/** Phase changes reach screen readers at most this often (polite, latest wins). */
export const PHASE_ANNOUNCE_MS = 2_000;

/** Since the run started; a run this tab saw start without a time counts from first sight. */
function Elapsed({ since, runId }: { readonly since: string | undefined; readonly runId: string }) {
  const [seen, setSeen] = useState({ runId, at: new Date().toISOString() });
  if (seen.runId !== runId) setSeen({ runId, at: new Date().toISOString() });
  const ms = useElapsed(since ?? seen.at);
  if (ms === undefined) return null;
  return <span className="tabular-nums">{formatElapsed(ms)}</span>;
}

/**
 * The status (left of the one row): agent (its icon, KOBE-901) · elapsed · phase; or why nothing
 * runs while the panel is open.
 * No model: the Model selector below the composer shows it (KOBE-942).
 */
function StatusRow({
  state,
  mode,
  phase,
  budgetStop,
}: {
  readonly state: ThreadState;
  readonly mode: SteeringMode;
  readonly phase: RunPhase | undefined;
  readonly budgetStop: BudgetStatus | null;
}) {
  const draftAgent = useDraftAgentName();
  const draftIcon = useDraftAgentIcon();
  const usesDraft = state.summary?.agentName == null && state.summary?.agentId == null;
  const agent = state.summary?.agentName ?? (usesDraft ? draftAgent : null);
  const agentIcon = usesDraft ? draftIcon : state.summary?.agentIcon;
  if (mode === "interrupted") {
    const waiting = queuedMessages(state).length;
    return (
      <p className="m-0 text-sm" role="alert">
        <strong>The run was interrupted</strong> because the workspace stopped. It may have done
        part of its work, so it is not retried automatically.
        {waiting > 0 ? ` ${waiting} queued message${waiting === 1 ? " waits" : "s wait"}.` : ""}
        {budgetStop && (
          // KOBE-1149: the budget stopped what was queued; the notice stands where Continue was.
          <span className="block" data-kaiju-steering-budget>
            {budgetBannerText(budgetStop) ?? "The budget is used up."}
          </span>
        )}
      </p>
    );
  }
  if (!phase) {
    return (
      <p className="text-muted-foreground m-0 text-xs">
        {state.queuePaused ? (
          <>
            <strong className="text-foreground">Queue paused.</strong> The messages below wait until
            you resume the queue (sending a new message resumes it too).
          </>
        ) : (
          "Queued: the next message starts in a moment"
        )}
      </p>
    );
  }
  return (
    <p className="text-muted-foreground m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs">
      {agent && <AgentIconBadge icon={agentIcon} name={agent} className="size-5 text-xs" />}
      {agent && <span aria-hidden>·</span>}
      <Elapsed since={runStartedAt(state)} runId={currentRunId(state) ?? ""} />
      <span aria-hidden>·</span>
      {phase.kind === "approval" || phase.kind === "question" ? (
        <ApprovalPhase kind={phase.kind} reader={state.summary?.readOnly === true} />
      ) : (
        <span data-phase={phase.kind} className="text-foreground">
          {phaseText(phase)}
        </span>
      )}
    </p>
  );
}

/**
 * "Waiting for your approval" above the composer until the approval is decided (KOBE-301), or
 * "Waiting for your answer" while the agent's question waits (KOBE-1171): amber with a clock, and
 * Show to bring the card back into view when the member scrolled away.
 */
function ApprovalPhase({
  kind,
  reader,
}: {
  readonly kind: "approval" | "question";
  readonly reader: boolean;
}) {
  const question = kind === "question";
  return (
    <>
      <span
        data-phase={kind}
        data-kaiju-approval-note={question ? undefined : ""}
        className={cn("inline-flex items-center gap-1 font-medium", toneClass("attention"))}
      >
        <ClockIcon aria-hidden className="size-3.5 shrink-0" />
        {phaseText({ kind })}
      </span>
      {!reader && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto px-1 py-0 text-xs"
          onClick={() => (question ? focusWaitingQuestion() : scrollToPendingApproval())}
        >
          Show
        </Button>
      )}
    </>
  );
}

/** The Stop button's red tint, from the status colours (app/theme.css, Tailwind names). */
export const STOP_TINT =
  "border-status-failed bg-status-failed-bg text-status-failed hover:bg-status-failed-bg hover:text-status-failed dark:bg-status-failed-bg dark:hover:bg-status-failed-bg dark:border-status-failed";

/**
 * The controls (right of the one row): Stop (and pause or resume the queue) while a run holds the
 * thread; Retry and Continue when interrupted. Steer sits in the composer, next to Queue
 * (KOBE-942).
 */
function ControlsRow({
  extras,
  controller,
  mode,
  budgetStopped,
}: {
  readonly extras: KaijuThreadExtras;
  readonly controller: ThreadController;
  readonly mode: SteeringMode;
  readonly budgetStopped: boolean;
}) {
  const { state } = extras;
  const queued = queuedMessages(state).length;
  if (mode === "interrupted") {
    return (
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        {state.interruptedRun !== null && (
          <Button
            type="button"
            size="xs"
            onClick={() => void controller.retry()}
            disabled={isBusy(state, "retry")}
          >
            Retry from last entry
          </Button>
        )}
        {/* A budget stop leaves nothing for Continue to start (KOBE-1149). */}
        {!budgetStopped && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void controller.continueWithoutRetry()}
            disabled={isBusy(state, "resume")}
          >
            Continue without retry
          </Button>
        )}
      </div>
    );
  }
  const running = currentRunId(state) !== undefined;
  return (
    <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
      {queued > 0 &&
        (state.queuePaused ? (
          <IconAction
            command="resume-queue"
            size="sm"
            side="top"
            disabled={isBusy(state, "resume")}
            onClick={() => void controller.resumeQueue()}
          />
        ) : (
          running && (
            <IconAction
              command="pause-queue"
              size="sm"
              side="top"
              disabled={isBusy(state, "pause")}
              onClick={() => void controller.pauseQueue()}
            />
          )
        ))}
      {running && (
        // Red-tinted while the run streams (KOBE-301): the failed/denied status colour.
        <IconAction
          command="stop"
          size="sm"
          side="top"
          variant="outline"
          data-kaiju-stop
          className={STOP_TINT}
          disabled={isBusy(state, "stop")}
          onClick={stopBinding(controller, state).onSelect}
        >
          <SquareIcon aria-hidden className="size-3 fill-current" />
        </IconAction>
      )}
    </div>
  );
}

/**
 * The steering panel (CE10, KOBE-206), docked above the composer input in the fixed footer. Zero
 * height while the thread is idle; it expands (a grid-row transition, none under reduced motion)
 * while a run is active, queued, waiting for approval or interrupted. One line (status, then the
 * controls on the right) until the queue or queued app cards need rows below it (KOBE-942). Approval cards stay in the thread (KOBE-37); a reader of a shared thread sees the
 * status only. Phase changes go to a polite live region, throttled.
 */
export function SteeringPanel({ extras }: { readonly extras: KaijuThreadExtras }) {
  const { controller, state } = extras;
  const runId = currentRunId(state);
  const reader = state.summary?.readOnly === true;
  const toolResults = Object.values(state.live?.tools ?? {}).filter((t) => t.result).length;
  // The budget read is the viewer's own: it says something about the run only for its owner.
  const finishing = useBudgetFinishing(
    reader ? undefined : controller?.budgetStatus,
    runId,
    toolResults,
  );
  const phase = runPhase(state, finishing && !reader);
  const mode = controller ? steeringMode(state, phase) : "idle";
  const terminal = state.live?.terminal;
  const budgetStop = useBudgetStopped(
    reader ? undefined : controller?.budgetStatus,
    mode === "interrupted"
      ? `${terminal?.run_id ?? ""}:${terminal?.seq ?? ""}:${queuedMessages(state).length}`
      : undefined,
  );
  const said = useThrottledText(
    mode === "interrupted" ? "" : phase ? phaseText(phase) : "",
    PHASE_ANNOUNCE_MS,
  );
  // A reader of a shared thread only follows the run: no queue, controls or interrupted choices.
  const open = mode !== "idle" && (!reader || phase !== undefined);
  return (
    // A landmark only while open: an empty "Steering" region would be noise for screen readers.
    <div
      role={open ? "region" : undefined}
      aria-label={open ? "Steering" : undefined}
      data-state={open ? mode : "idle"}
      data-kaiju-steering
      className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-[state=active]:grid-rows-[1fr] data-[state=interrupted]:grid-rows-[1fr] data-[state=queued]:grid-rows-[1fr] data-[state=waiting]:grid-rows-[1fr] motion-reduce:transition-none"
    >
      <div className="min-h-0 overflow-hidden" inert={!open || undefined}>
        {open && controller && (
          <div className="bg-muted/30 mb-2 flex flex-col gap-1.5 rounded-xl border px-3 py-1.5">
            {/* One line until more is needed (KOBE-942): status and controls share a row and wrap
                only when they do not fit; the queue and app cards add rows of their own. */}
            <div
              data-kaiju-steering-row
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5"
            >
              <StatusRow state={state} mode={mode} phase={phase} budgetStop={budgetStop} />
              {!reader && (
                <ControlsRow
                  extras={extras}
                  controller={controller}
                  mode={mode}
                  budgetStopped={budgetStop !== null}
                />
              )}
            </div>
            {!reader && <SteeringQueue state={state} controller={controller} />}
          </div>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite" data-kaiju-phase-live>
        {said}
      </p>
    </div>
  );
}
