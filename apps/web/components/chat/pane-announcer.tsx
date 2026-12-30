"use client";

import { useEffect, useRef, useState } from "react";
import { askedAnnouncement, waitingQuestion } from "../../lib/chat/agent-question";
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
 * approval says so, since the member may be in the other pane. The agent's question card is
 * announced once when it appears ("The agent asked you 2 questions", KOBE-1171).
 */
export function PaneAnnouncer({ state }: { readonly state: ThreadState }) {
  const split = useSplit()?.split === true;
  const title = usePaneTitle();
  // The words are fixed when announced: opening or closing a split (or a rename) changes no text,
  // so nothing is announced again (KOBE-919 review).
  const naming = useRef({ title, split });
  useEffect(() => {
    naming.current = { title, split };
  });
  const [spoken, setSpoken] = useState<Spoken>(() => ({
    text: paneAnnouncement(state.announcement, title, split),
    n: 0,
  }));
  const say = (text: string) =>
    setSpoken((s) => ({
      text: paneAnnouncement(text, naming.current.title, naming.current.split),
      n: s.n + 1,
    }));
  const seq = useRef(state.announcementSeq);
  useEffect(() => {
    if (seq.current === state.announcementSeq) return;
    seq.current = state.announcementSeq;
    say(state.announcement);
  }, [state.announcementSeq, state.announcement]);
  // The run waiting for the member: once per run (a split only, where the panel may be out of view).
  const waitingRun = waitingReason(state) === "approval" ? (currentRunId(state) ?? "") : null;
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (waitingRun === null || !split || announced.current === waitingRun) return;
    announced.current = waitingRun;
    say(APPROVAL_WAITING);
  }, [waitingRun, split]);
  // KOBE-1171 (AU-14): the agent's question card is announced once, without moving the focus.
  const asked =
    state.summary?.readOnly === true ? undefined : waitingQuestion(state.live?.tools, Date.now());
  const askedId = asked?.question_id ?? null;
  const askedCount = asked?.questions.length ?? 0;
  const announcedQuestion = useRef<string | null>(null);
  useEffect(() => {
    if (askedId === null || announcedQuestion.current === askedId) return;
    announcedQuestion.current = askedId;
    say(askedAnnouncement(askedCount));
  }, [askedId, askedCount]);
  return (
    <p role="status" aria-live="polite" className="sr-only" data-kaiju-announcer="">
      {spoken.text}
      {/* A changing no-break space makes a repeated message a change screen readers announce. */}
      {spoken.n % 2 === 1 ? "\u00a0" : ""}
    </p>
  );
}
