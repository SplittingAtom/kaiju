"use client";

import { XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FocusEvent } from "react";
import { toastTitle } from "../../lib/chat/memory-toast";
import { createProposalsApi, type ProposalsApi } from "../../lib/memory/proposals-api";
import { createReviewApi, type Candidate, type ReviewApi } from "../../lib/memory/review-api";
import { visible } from "../../lib/security/visible";
import { onPassCompleted } from "../memory/review/arrival";
import { Button } from "../ui/button";
import { MemoryReviewDialog, outcomeText, type ReviewOutcome } from "./memory-review-dialog";
import { useToastLife } from "./use-toast-life";

/** How long the line after Save ("1 memory saved.") stays. */
export const MEMORY_OUTCOME_MS = 6_000;

interface Found {
  readonly passId: string;
  readonly candidates: readonly Candidate[];
  readonly canCurateWorkspace: boolean;
}

function focusComposer() {
  document.getElementById("kaiju-composer")?.focus();
}

/**
 * The new-memory toast just above the composer (KOBE-900). When a learning pass this tab watched
 * ends on the thread on screen with candidates (`use-learn.ts` announces it, `arrival.ts`), the
 * toast says how many the pass found ("New memory discovered", "3 new memories discovered") with
 * the first one on a line, **Review now** (the {@link MemoryReviewDialog} over the chat) and
 * Close. One toast per pass, never for another thread. It stays 30 s, fades over 5 s and is gone
 * (no fade under prefers-reduced-motion); hover or keyboard focus holds it (WCAG 2.2.1), Escape
 * closes it. The region is a polite status. Afterwards the candidates wait as before: the + count
 * and To review.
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
  const [found, setFound] = useState<Found | null>(null);
  const [reviewing, setReviewing] = useState<Found | null>(null);
  const [outcome, setOutcome] = useState("");
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const current = useRef(threadId);
  current.current = threadId;

  // Another thread on screen: this one's toast and dialog go (its candidates wait on + as before).
  useEffect(() => {
    setFound(null);
    setReviewing(null);
    setOutcome("");
  }, [threadId]);

  useEffect(
    () =>
      onPassCompleted((pass) => {
        if (pass.threadId !== current.current || pass.candidates <= 0) return;
        void api.list(pass.threadId).then((res) => {
          if (!res.ok || current.current !== pass.threadId) return;
          const mine = res.data.candidates.filter((c) => c.passId === pass.passId);
          if (mine.length === 0) return;
          setHovered(false);
          setFocused(false);
          setFound({
            passId: pass.passId,
            candidates: mine,
            canCurateWorkspace: res.data.canCurateWorkspace,
          });
        });
      }),
    [api],
  );

  const phase = useToastLife(found?.passId ?? null, hovered || focused);
  useEffect(() => {
    if (phase === "gone") setFound(null);
  }, [phase]);

  useEffect(() => {
    if (outcome === "") return undefined;
    const timer = setTimeout(() => setOutcome(""), MEMORY_OUTCOME_MS);
    return () => clearTimeout(timer);
  }, [outcome]);

  const close = () => {
    setFound(null);
    focusComposer();
  };
  const reviewNow = () => {
    if (!found || threadId === undefined) return;
    setReviewing(found);
    setFound(null);
    // The bell's notice for this pass: seen, as when To review opened by itself (KOBE-396).
    void api.seen(threadId);
  };
  const done = (result: ReviewOutcome | null) => {
    setReviewing(null);
    if (result) setOutcome(outcomeText(result));
  };
  const blur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
  };

  const shown = found !== null && phase !== "gone";
  const first = found?.candidates[0];
  return (
    <>
      <div
        role="status"
        data-kaiju-memory-toast-region=""
        className="pointer-events-none absolute start-0 end-0 bottom-full z-30 mb-2 flex justify-center"
      >
        {shown && first !== undefined && (
          <div
            data-kaiju-memory-toast={phase}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={blur}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                close();
              }
            }}
            className={
              "bg-background text-foreground pointer-events-auto flex w-full max-w-[min(32rem,calc(100vw-2rem))] items-center gap-3 rounded-lg border px-3 py-2 shadow-md motion-reduce:transition-none " +
              (phase === "fading"
                ? "opacity-0 transition-opacity duration-[5000ms] ease-linear"
                : "opacity-100")
            }
          >
            <div className="min-w-0 flex-1">
              <p className="m-0 text-sm font-medium">{toastTitle(found.candidates.length)}</p>
              <p
                className="text-muted-foreground m-0 truncate text-xs"
                title={visible(first.statement)}
              >
                {visible(first.statement)}
              </p>
            </div>
            <Button type="button" size="sm" onClick={reviewNow}>
              Review now
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Close"
              title="Close"
              onClick={close}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        )}
        {!shown && outcome !== "" && (
          <p
            data-kaiju-memory-outcome=""
            className="bg-background text-foreground m-0 rounded-md border px-2 py-1 text-xs shadow-md"
          >
            {outcome}
          </p>
        )}
      </div>
      {reviewing && threadId !== undefined && (
        <MemoryReviewDialog
          threadId={threadId}
          candidates={reviewing.candidates}
          canCurateWorkspace={reviewing.canCurateWorkspace}
          api={api}
          proposalsApi={proposalsApi}
          onClose={done}
        />
      )}
    </>
  );
}
