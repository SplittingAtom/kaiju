"use client";

import { useEffect, useMemo, useState } from "react";
import {
  createAgentSuggestionApi,
  suggestedAgentPrompt,
  type AgentSuggestionApi,
  type AgentSuggestionOffer as Offer,
  type SuggestionAnswer,
} from "../../lib/agents/suggestion-api";
import styles from "./chat.module.css";

/** Runs this page already asked about (several panes, remounts): one check per ended turn. */
const asked = new Set<string>();

/** Forget the runs asked about (tests). */
export function resetAgentSuggestionChecks(): void {
  asked.clear();
}

export const SUGGESTIONS_OFF_TEXT =
  "Agent suggestions are off. Turn them back on in My memory › Suggest agents from my memory.";

/**
 * The one-line agent suggestion under the reply (KOBE-1036, Agent builder 5.13, AB-17). After an
 * interactive turn on screen ends (`runId`: the run that just completed), the server is asked once
 * whether the member's own memories hold a repeated setup; when it offers, the line shows the
 * offer with **Build it** (puts the `/agent` request with the member's own notes in the composer,
 * nothing sent), **Not now** and **Don't suggest again**. The server decides which turns count,
 * the memory switches and the weekly cap; the model never sees the check or the offer.
 */
export function AgentSuggestionOffer({
  teamId,
  runId,
  onBuild,
  api: givenApi,
}: {
  readonly teamId: string;
  /** The run that just completed on screen; undefined while none did. */
  readonly runId: string | undefined;
  /** Puts the request in this conversation's composer. */
  readonly onBuild: (text: string) => void;
  readonly api?: AgentSuggestionApi;
}) {
  const api = useMemo(() => givenApi ?? createAgentSuggestionApi(teamId), [givenApi, teamId]);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [outcome, setOutcome] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (runId === undefined || asked.has(runId)) return undefined;
    asked.add(runId);
    let current = true;
    void api.check(runId).then((res) => {
      if (current && res.ok && res.data.offer) {
        setOutcome("");
        setOffer(res.data.offer);
      }
    });
    return () => {
      current = false;
    };
  }, [api, runId]);

  if (offer === null)
    return outcome === "" ? null : (
      <p className={styles.who} role="status" data-kaiju-agent-suggestion-outcome="">
        {outcome}
      </p>
    );

  const answer = (choice: SuggestionAnswer) => async () => {
    setBusy(true);
    const res = await api.answer(choice, choice === "build" ? offer.itemIds : []);
    setBusy(false);
    if (!res.ok) {
      setOutcome("That didn't work. Try again later.");
      setOffer(null);
      return;
    }
    setOffer(null);
    if (choice === "build") {
      onBuild(suggestedAgentPrompt(offer.topic, res.data.notes));
      setOutcome(
        "The agent request is in the composer with your notes: review it and send it to start building.",
      );
    } else setOutcome(choice === "never" ? SUGGESTIONS_OFF_TEXT : "");
  };

  return (
    <div
      className={styles.closable}
      role="group"
      aria-label="Agent suggestion"
      data-kaiju-agent-suggestion=""
    >
      <p className={styles.closableBody}>{offer.text}</p>
      <button type="button" disabled={busy} onClick={() => void answer("build")()}>
        Build it
      </button>
      <button type="button" disabled={busy} onClick={() => void answer("not_now")()}>
        Not now
      </button>
      <button type="button" disabled={busy} onClick={() => void answer("never")()}>
        Don&apos;t suggest again
      </button>
    </div>
  );
}
