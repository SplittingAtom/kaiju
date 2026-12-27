"use client";

import { useAui } from "@assistant-ui/react";
import { useContext, useEffect, useState } from "react";
import type { BudgetStatus } from "../../lib/admin/api/budgets";
import type { RunUsage } from "../../lib/admin/api/usage";
import { formatTokens, formatUsd } from "../../lib/admin/usage-format";
import type { TerminalEvent } from "../../lib/chat/live";
import type { ThreadState } from "../../lib/chat/thread-state";
import type { ThreadController } from "../../lib/chat/thread-controller";
import { ErrorNotice } from "../admin/error-notice";
import type { KaijuThreadExtras } from "./kaiju-runtime";
import { ClosableNotice } from "./closable-notice";
import { AgentSuggestionOffer } from "./agent-suggestion-offer";
import { ChatSessionContext } from "./kaiju-runtime";
import { VolumeLostNotice } from "../files/volume-lost-notice";
import { VOLUME_LOST_CODE } from "../../lib/workspace/rebuild";
import { NoticeSlot } from "./slots";
import { ERROR_BLOCK, PaneName, WARN_BLOCK } from "./run-error-block";
import styles from "./chat.module.css";

/** Connection, notices and how the last run ended (D14, D16). */
function RunStatus({
  state,
  controller,
  endedRuns,
}: {
  readonly state: ThreadState;
  readonly controller: ThreadController;
  readonly endedRuns: ReadonlySet<string> | undefined;
}) {
  const live = state.live;
  const terminal = live?.terminal;
  // KOBE-1117 (ES-1): a run's ending shows on its answer; a notice only when it found none.
  const onAnswer = live !== undefined && endedRuns?.has(live.runId) === true;
  return (
    <>
      {state.connection === "reconnecting" && (
        <p className={WARN_BLOCK} role="status">
          Reconnecting to the live stream… Nothing is lost: it resumes where it stopped.
        </p>
      )}
      {state.connection === "lost" && (
        <div className={WARN_BLOCK} role="alert">
          Live updates stopped. The run goes on without you; nothing is lost. This can happen when
          too many Kaiju tabs or devices follow runs at once (each person can follow 16 per server):
          close some, then reconnect.{" "}
          <button type="button" onClick={controller.reconnect}>
            Reconnect
          </button>
        </div>
      )}
      {live?.notices.map((notice, i) => (
        <NoticeSlot key={`${live.runId}:${i}`} notice={notice} />
      ))}
      {terminal && !onAnswer && <TerminalNotice terminal={terminal} />}
    </>
  );
}

/**
 * How the last run ended, when it says more than "done" (closable, KOBE-468), for a run whose
 * ending could not be placed on an answer (KOBE-1117: e.g. its prompt never reached the tree).
 */
function TerminalNotice({ terminal }: { readonly terminal: TerminalEvent }) {
  const id = `${terminal.run_id}:${terminal.seq}`;
  const session = useContext(ChatSessionContext);
  switch (terminal.type) {
    case "run.failed":
      return (
        <ClosableNotice id={id} label="Close notice about the failed run" role="alert">
          <p className={ERROR_BLOCK}>
            <PaneName />
            The run failed: {terminal.payload.error.message}
          </p>
          {/* KOBE-739: the workspace's storage was lost with its server; offer the rebuild. */}
          {terminal.payload.error.code === VOLUME_LOST_CODE && session && (
            <VolumeLostNotice api={session.files.rebuild} mode="known" />
          )}
        </ClosableNotice>
      );
    case "run.budget_stopped":
      return (
        <ClosableNotice id={id} label="Close notice about the stopped run" role="alert">
          <p className={WARN_BLOCK}>
            <PaneName />
            The run stopped after its last step: {terminal.payload.message}
          </p>
        </ClosableNotice>
      );
    case "run.interrupted":
      return terminal.payload.reason === "cancelled" ? (
        <ClosableNotice id={id} label="Close notice about the stopped run">
          <p className="text-muted-foreground px-1 text-xs">Stopped.</p>
        </ClosableNotice>
      ) : null;
    default:
      return null;
  }
}

function ActionError({
  state,
  controller,
}: {
  readonly state: ThreadState;
  readonly controller: ThreadController;
}) {
  const aui = useAui();
  const failure = state.actionError;
  if (!failure) return null;
  return (
    <div>
      <ErrorNotice error={failure.error} />
      <div className={styles.composerActions}>
        {failure.draft !== undefined && (
          <button
            type="button"
            onClick={() => {
              aui.composer.setText(failure.draft ?? "");
              controller.clearError();
            }}
          >
            Put my message back
          </button>
        )}
        <button type="button" onClick={controller.clearError}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** The gateway writes usage within about a second of a call ending (batched). */
const USAGE_SETTLE_MS = 1_500;

/**
 * Run details: tokens and spend of the run that just ended (KOBE-43), as the model gateway
 * measured them. Fetched once per ended run; nothing is shown when the run made no model call.
 */
function RunUsageLine({
  state,
  controller,
}: {
  readonly state: ThreadState;
  readonly controller: ThreadController;
}) {
  const runId = state.live?.terminal ? state.live.runId : undefined;
  const [usage, setUsage] = useState<RunUsage | null>(null);
  useEffect(() => {
    setUsage(null);
    if (!runId) return;
    let current = true;
    const timer = setTimeout(() => {
      void controller.runUsage(runId).then((res) => {
        if (current && res.ok && res.data.calls > 0) setUsage(res.data);
      });
    }, USAGE_SETTLE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [runId, controller]);
  if (!usage || usage.runId !== runId) return null;
  const cached = usage.cacheReadTokens + usage.cacheWriteTokens;
  const parts = [
    `${formatTokens(usage.inputTokens)} input`,
    ...(cached > 0 ? [`${formatTokens(cached)} cached`] : []),
    `${formatTokens(usage.outputTokens)} output tokens`,
    `${usage.calls} model call${usage.calls === 1 ? "" : "s"}`,
    ...(usage.unpricedCalls < usage.calls ? [formatUsd(usage.costUsd)] : []),
  ];
  return (
    <p className={styles.who} aria-label="Run usage">
      {parts.join(" · ")}
      {usage.estimatedCalls > 0 ? " (partly estimated)" : ""}
    </p>
  );
}

const SCOPE_WORDS = { site: "The site's", team: "Your team's", user: "Your" } as const;

/** The budget banner's sentence for the most used budget (KOBE-42, D30 "warn the user"). */
export function budgetBannerText(status: BudgetStatus): string | null {
  const line = [...status.lines]
    .filter((l) => l.state !== "ok")
    .sort((a, b) => b.percent - a.percent)[0];
  if (!line) return null;
  const which = `${SCOPE_WORDS[line.scope]} ${line.period === "month" ? "monthly" : "daily"} ${line.unit === "tokens" ? "token" : "model"} budget`;
  return line.state === "exhausted"
    ? `${which} is used up: new messages can't start a run until it is raised or the ${line.period} ends.`
    : `${which} is ${line.percent} % used.`;
}

/** Warns at 80 % and says why runs are refused at 100 % (checked on open and after each run). */
function BudgetBanner({
  state,
  controller,
}: {
  readonly state: ThreadState;
  readonly controller: ThreadController;
}) {
  const ended = state.live?.terminal ? state.live.runId : "";
  const [status, setStatus] = useState<BudgetStatus | null>(null);
  useEffect(() => {
    let current = true;
    void controller.budgetStatus().then((res) => {
      if (current) setStatus(res.ok ? res.data : null);
    });
    return () => {
      current = false;
    };
  }, [ended, controller]);
  const sentence = status ? budgetBannerText(status) : null;
  if (!sentence || !status) return null;
  return (
    <p
      className={status.state === "exhausted" ? ERROR_BLOCK : WARN_BLOCK}
      role={status.state === "exhausted" ? "alert" : "status"}
      aria-label="Budget"
    >
      {sentence}
    </p>
  );
}

/**
 * The agent suggestion after a turn the member sent ends (KOBE-1036, Agent builder 5.13): asked
 * once per completed run; Build it puts the `/agent` request in this conversation's composer.
 */
function AgentSuggestion({ state }: { readonly state: ThreadState }) {
  const aui = useAui();
  const session = useContext(ChatSessionContext);
  const terminal = state.live?.terminal;
  const runId = terminal?.type === "run.completed" ? state.live?.runId : undefined;
  if (!session) return null;
  return (
    <AgentSuggestionOffer
      teamId={session.teamId}
      runId={runId}
      onBuild={(text) => {
        aui.composer.setText(text);
        document.getElementById("kaiju-composer")?.focus();
      }}
    />
  );
}

/**
 * What the conversation says about its runs above the steering panel (KOBE-206 moved the queue,
 * Steer, Stop, Retry and Continue into `steering-panel.tsx`): connection, run notices, how the
 * last run ended, its usage, the budget banner and the last failed action.
 */
export function RunNotices({ extras }: { readonly extras: KaijuThreadExtras }) {
  const { controller, state, endedRuns } = extras;
  if (!controller) return null;
  // A reader of a shared thread only follows it: no usage, queue, retry or other owner controls.
  if (state.summary?.readOnly === true) {
    return (
      <>
        <RunStatus state={state} controller={controller} endedRuns={endedRuns} />
        <ActionError state={state} controller={controller} />
      </>
    );
  }
  return (
    <>
      <RunStatus state={state} controller={controller} endedRuns={endedRuns} />
      <RunUsageLine state={state} controller={controller} />
      <AgentSuggestion state={state} />
      <BudgetBanner state={state} controller={controller} />
      <ActionError state={state} controller={controller} />
    </>
  );
}
