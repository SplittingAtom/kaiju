"use client";

import { useContext, useEffect, useState } from "react";
import { FlaskConicalIcon } from "lucide-react";
import { getDraft } from "../../lib/skills/drafts-api";
import {
  estimateDraftEval,
  estimateText,
  startDraftEval,
  type EvalEstimateView,
  type EvalMode,
} from "../../lib/skills/evals-api";
import { draftHref } from "../skills/draft-href";
import { InlineLink } from "../shell/text-links";
import { Button } from "../ui/button";
import { ChatSessionContext } from "./kaiju-runtime";
import styles from "./chat.module.css";

/** `run_skill_draft_eval` (KOBE-962): the agent's tool name. */
export const RUN_SKILL_DRAFT_EVAL_TOOL = "run_skill_draft_eval";

/** The call's draft and mode, as the agent asked (the server checks both again on Run). */
export function evalCallOf(args: unknown): { draftId: string; mode: EvalMode } | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const { draft_id: draftId, mode } = args as { draft_id?: unknown; mode?: unknown };
  if (typeof draftId !== "string" || !/^[0-9a-f-]{36}$/i.test(draftId)) return undefined;
  return { draftId, mode: mode === "with_only" ? "with_only" : "full" };
}

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly name: string; readonly view: EvalEstimateView }
  | {
      readonly kind: "starting" | "started";
      readonly name: string;
      readonly view: EvalEstimateView;
    }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The card under a `run_skill_draft_eval` call (KOBE-962, skill builder SB-14): the agent never
 * starts an eval; the member does, here. The draft's name and the estimate are read from the
 * server for the member (never taken from the tool result), so what they confirm is what runs:
 * the draft's current revision, charged to their budget. Nothing runs until they click Run.
 */
export function SkillEvalCard({ args, done }: { readonly args: unknown; readonly done: boolean }) {
  const teamId = useContext(ChatSessionContext)?.teamId;
  const call = evalCallOf(args);
  const [state, setState] = useState<State>({ kind: "loading" });
  const draftId = call?.draftId;
  const mode = call?.mode ?? "full";
  useEffect(() => {
    if (!done || !teamId || !draftId) return;
    let live = true;
    void Promise.all([getDraft(teamId, draftId), estimateDraftEval(teamId, draftId, mode)]).then(
      ([draft, estimate]) => {
        if (!live) return;
        if (!draft.ok) setState({ kind: "failed", message: draft.error.message });
        else if (!estimate.ok) setState({ kind: "failed", message: estimate.error.message });
        else setState({ kind: "ready", name: draft.data.draft.name, view: estimate.data });
      },
    );
    return () => {
      live = false;
    };
  }, [done, teamId, draftId, mode]);
  if (!done || !call || !teamId || state.kind === "loading") return null;
  if (state.kind === "failed")
    return (
      <p className={styles.notice} role="note">
        The eval can't be prepared: {state.message}
      </p>
    );
  const run = () => {
    setState({ ...state, kind: "starting" });
    void startDraftEval(teamId, call.draftId, mode).then((res) =>
      setState(
        res.ok ? { ...state, kind: "started" } : { kind: "failed", message: res.error.message },
      ),
    );
  };
  const blocked = state.view.blocked;
  return (
    <div className={`${styles.fileCard} kaiju-panel`}>
      <FlaskConicalIcon aria-hidden className="size-4" />
      <div className={styles.fileInfo}>
        <span className={styles.fileName}>
          Run evals of {state.name} (
          {mode === "full" ? "with and without the skill" : "with the skill"})
        </span>
        <span className={styles.fileMeta}>{estimateText(state.view.estimate)}</span>
        {blocked && <span className={styles.fileMeta}>{blocked.message}</span>}
        {state.kind === "started" && (
          <span className={styles.fileMeta} role="status">
            Started. Results appear in the draft's Evals.
          </span>
        )}
      </div>
      {state.kind === "started" ? (
        <InlineLink href={draftHref(call.draftId)}>Open in Workbench</InlineLink>
      ) : (
        <Button size="sm" disabled={state.kind === "starting" || blocked !== null} onClick={run}>
          Run
        </Button>
      )}
    </div>
  );
}
