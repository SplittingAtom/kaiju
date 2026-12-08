"use client";

import { useEffect, useRef, useState } from "react";
import { waitingReason } from "../../lib/chat/edge-glow";
import { paneAnnouncement } from "../../lib/chat/split-screen";
import { currentRunId, type ThreadState } from "../../lib/chat/thread-state";
import { usePaneTitle } from "./pane-strip";
import { useSplit } from "./split-state";

export const APPROVAL_WAITING = "Waiting for your approval.";

interface Spoken {
  readonly text: string;
  readonly n: number;
}

/**
 * The conversation's polite live region: what its controller announces (sent, finished, failed).
 * With two panes open (split conversations SC-D, KOBE-919) each announcement names its
 * conversation ("Quarterly report: The run failed."), and a run that starts waiting for an
 * approval says so, since the member may be in the other pane.
 */
export function PaneAnnouncer({ state }: { readonly state: ThreadState }) {
  const split = useSplit()?.split === true;
  const title = usePaneTitle();
  const [spoken, setSpoken] = useState<Spoken>({ text: state.announcement, n: 0 });
  const seq = useRef(state.announcementSeq);
  useEffect(() => {
    if (seq.current === state.announcementSeq) return;
    seq.current = state.announcementSeq;
    setSpoken((s) => ({ text: state.announcement, n: s.n + 1 }));
  }, [state.announcementSeq, state.announcement]);
  // The run waiting for the member: once per run (a split only, where the panel may be out of view).
  const waitingRun = waitingReason(state) === "approval" ? (currentRunId(state) ?? "") : null;
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (waitingRun === null || !split || announced.current === waitingRun) return;
    announced.current = waitingRun;
    setSpoken((s) => ({ text: APPROVAL_WAITING, n: s.n + 1 }));
  }, [waitingRun, split]);
  return (
    <p role="status" aria-live="polite" className="sr-only" data-kaiju-announcer="">
      {paneAnnouncement(spoken.text, title, split)}
      {/* A changing no-break space makes a repeated message a change screen readers announce. */}
      {spoken.n % 2 === 1 ? " " : ""}
    </p>
  );
}
