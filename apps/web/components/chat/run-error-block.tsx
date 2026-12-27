"use client";

import {
  ActionBarPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  useAuiState,
} from "@assistant-ui/react";
import { CircleAlertIcon, CircleStopIcon, WalletIcon } from "lucide-react";
import { useContext, useId, useState } from "react";
import { endingOf, type RunEnding } from "../../lib/chat/run-endings";
import { cn } from "../../lib/utils";
import { VOLUME_LOST_CODE } from "../../lib/workspace/rebuild";
import { VolumeLostNotice } from "../files/volume-lost-notice";
import { Button } from "../ui/button";
import { ChatSessionContext } from "./kaiju-runtime";
import { usePaneTitle } from "./pane-strip";
import { useSplit } from "./split-state";

/**
 * A run's ending on its answer (KOBE-1117, ES-1..ES-5), in assistant-ui's error-state style: the
 * block `MessagePrimitive.Error` shows for a message whose status is `incomplete` with reason
 * `error` (a failed run, a budget stop), under whatever the run produced (ES-4), with Retry
 * (ES-3) and a Details toggle (ES-5); a quiet "Stopped." receipt after the member's Stop.
 */

/** The look of the error block, shared with the thread-level banners (ES-2: restyled to match). */
export const ERROR_BLOCK =
  "border-status-failed/40 bg-status-failed-bg text-status-failed rounded-md border px-3 py-2 text-sm";
export const WARN_BLOCK =
  "border-status-attention/40 bg-status-attention-bg text-foreground rounded-md border px-3 py-2 text-sm";

/** With two panes open (KOBE-919) an alert says which conversation it is about, to screen readers. */
export function PaneName() {
  const split = useSplit()?.split === true;
  const title = usePaneTitle();
  return split ? <span className="sr-only">{`${title}: `}</span> : null;
}

function useEnding(): RunEnding | undefined {
  const status = useAuiState((s) => s.message.status);
  return endingOf(status);
}

/** Error code, model and the run id to quote to an admin; nothing else (never raw errors). */
function Details({ ending }: { readonly ending: RunEnding }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rows: [string, string][] = [
    ...(ending.code ? ([["Error code", ending.code]] as [string, string][]) : []),
    ...(ending.model ? ([["Model", ending.model]] as [string, string][]) : []),
    ...(ending.runId ? ([["Reference", ending.runId]] as [string, string][]) : []),
  ];
  if (rows.length === 0) return null;
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Hide details" : "Details"}
      </Button>
      {open && (
        <dl
          id={id}
          aria-label="Error details"
          className="text-muted-foreground basis-full grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs"
        >
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt>{term}</dt>
              <dd className="font-mono break-all select-all">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function ErrorBlock({
  ending,
  canRetry,
}: {
  readonly ending: RunEnding;
  readonly canRetry: boolean;
}) {
  const session = useContext(ChatSessionContext);
  const budget = ending.kind === "budget";
  const Icon = budget ? WalletIcon : CircleAlertIcon;
  return (
    <ErrorPrimitive.Root
      // History is quiet: only the run that just ended is announced, once (ac-3).
      role={ending.live ? "alert" : "group"}
      aria-label={budget ? "Run stopped by the budget" : "Run failed"}
      data-kaiju-run-error={ending.kind}
      className={cn("mx-2 mt-2 flex flex-col gap-1.5", budget ? WARN_BLOCK : ERROR_BLOCK)}
    >
      <p className="flex items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 wrap-break-word">
          <PaneName />
          <ErrorPrimitive.Message>{ending.message}</ErrorPrimitive.Message>
        </span>
      </p>
      {/* KOBE-739: the workspace's storage was lost with its server; offer the rebuild. */}
      {ending.code === VOLUME_LOST_CODE && session && (
        <VolumeLostNotice api={session.files.rebuild} mode="known" />
      )}
      <div className="text-foreground flex flex-wrap items-center gap-1.5">
        {canRetry && (
          <ActionBarPrimitive.Reload asChild>
            <Button type="button" size="xs" variant="outline">
              Retry
            </Button>
          </ActionBarPrimitive.Reload>
        )}
        <Details ending={ending} />
      </div>
    </ErrorPrimitive.Root>
  );
}

/** The quiet receipt of the member's Stop (ES-2): no Retry (ES-3). */
function StoppedReceipt() {
  return (
    <p
      data-kaiju-run-error="stopped"
      // The stopped run's marker (KOBE-209), on its answer instead of a row of its own.
      data-kaiju-marker="stopped"
      className="text-muted-foreground mx-2 mt-1 flex items-center gap-1.5 text-xs"
    >
      <CircleStopIcon aria-hidden className="size-3.5" />
      Stopped.
    </p>
  );
}

/**
 * Under the answer's parts. `canRetry`: the viewer may regenerate this answer (never a reader of
 * a shared thread); Retry is assistant-ui's Reload, the same as the answer's Regenerate.
 */
export function RunEndBlock({ canRetry }: { readonly canRetry: boolean }) {
  const ending = useEnding();
  if (!ending) return null;
  if (ending.kind === "stopped") return <StoppedReceipt />;
  return (
    <MessagePrimitive.Error>
      <ErrorBlock ending={ending} canRetry={canRetry} />
    </MessagePrimitive.Error>
  );
}
