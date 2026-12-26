"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  MEMORY_TOAST_FADE_MS,
  MEMORY_TOAST_VISIBLE_MS,
  toastTitle,
} from "../../lib/chat/memory-toast";
import { createProposalsApi, type ProposalsApi } from "../../lib/memory/proposals-api";
import { createReviewApi, type Candidate, type ReviewApi } from "../../lib/memory/review-api";
import { visible } from "../../lib/security/visible";
import { toast } from "../../lib/ui/toast";
import { onPassCompleted } from "../memory/review/arrival";
import { MemoryReviewDialog, outcomeText, type ReviewOutcome } from "./memory-review-dialog";

/** One memory toast per thread (a newer pass replaces it), and one line for what Save did. */
export const MEMORY_TOAST_ID = "kaiju-memory-toast";
const toastIdFor = (threadId: string | undefined) => `${MEMORY_TOAST_ID}:${threadId ?? ""}`;
export const MEMORY_OUTCOME_ID = "kaiju-memory-outcome";

interface Found {
  readonly passId: string;
  readonly candidates: readonly Candidate[];
  readonly canCurateWorkspace: boolean;
}

/**
 * The new-memory toast (KOBE-900, a sonner toast since KOBE-1115). When a learning pass this tab
 * watched ends on the thread on screen with candidates (`use-learn.ts` announces it, `arrival.ts`),
 * the toast says how many the pass found ("New memory discovered", "3 new memories discovered")
 * with the first one on a line, and **Review now** (the {@link MemoryReviewDialog} over the chat).
 * One toast per pass, never for another thread. It stays 30 s and fades over 5 s (no fade under
 * prefers-reduced-motion); hover or keyboard focus holds it (WCAG 2.2.1), Escape and Close close
 * it (`lib/ui/toast.ts`). Afterwards the candidates wait as before: the + count and To review.
 * What the dialog's Save did ("1 memory saved.") is a plain confirmation toast.
 */
export function MemoryToast({
  teamId,
  threadId,
  api: givenApi,
  proposalsApi: givenProposalsApi,
}: {
  readonly teamId: string;
  /** The thread on screen; undefined for a conversation not started. */
  readonly threadId: string | undefined;
  readonly api?: Pick<ReviewApi, "list" | "save" | "dismiss" | "seen">;
  readonly proposalsApi?: Pick<ProposalsApi, "propose">;
}) {
  const api = useMemo(() => givenApi ?? createReviewApi(teamId), [givenApi, teamId]);
  const proposalsApi = useMemo(
    () => givenProposalsApi ?? createProposalsApi(teamId),
    [givenProposalsApi, teamId],
  );
  const [reviewing, setReviewing] = useState<Found | null>(null);
  const current = useRef(threadId);
  current.current = threadId;

  // Another thread on screen: this one's toast and dialog go (its candidates wait on + as before).
  useEffect(() => {
    setReviewing(null);
    return () => toast.dismiss(toastIdFor(threadId));
  }, [threadId]);

  useEffect(
    () =>
      onPassCompleted((pass) => {
        if (pass.threadId !== current.current || pass.candidates <= 0) return;
        void api.list(pass.threadId).then((res) => {
          if (!res.ok || current.current !== pass.threadId) return;
          const mine = res.data.candidates.filter((c) => c.passId === pass.passId);
          const first = mine[0];
          if (first === undefined) return;
          const found: Found = {
            passId: pass.passId,
            candidates: mine,
            canCurateWorkspace: res.data.canCurateWorkspace,
          };
          toast.info(toastTitle(mine.length), {
            id: toastIdFor(pass.threadId),
            description: visible(first.statement),
            duration: MEMORY_TOAST_VISIBLE_MS,
            fadeMs: MEMORY_TOAST_FADE_MS,
            testId: MEMORY_TOAST_ID,
            action: {
              label: "Review now",
              onClick: () => {
                if (current.current !== pass.threadId) return;
                setReviewing(found);
                // The bell's notice for this pass: seen, as when To review opened itself (KOBE-396).
                void api.seen(pass.threadId);
              },
            },
          });
        });
      }),
    [api],
  );

  const done = (result: ReviewOutcome | null) => {
    setReviewing(null);
    if (result) toast.success(outcomeText(result), { id: MEMORY_OUTCOME_ID });
  };

  return reviewing && threadId !== undefined ? (
    <MemoryReviewDialog
      threadId={threadId}
      candidates={reviewing.candidates}
      canCurateWorkspace={reviewing.canCurateWorkspace}
      api={api}
      proposalsApi={proposalsApi}
      onClose={done}
    />
  ) : null;
}
