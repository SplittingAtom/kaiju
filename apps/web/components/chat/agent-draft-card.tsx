"use client";

import type { AgentDraftProposal } from "@kaiju/protocol";
import type { Camelized } from "../../lib/api/casing";
import { BotIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import {
  readProposalOutcome,
  recordedAgentDraftSaves,
  saveProposal,
  writeProposalOutcome,
  type ProposalOutcome,
  type RecordedAgentDraftSave,
} from "../../lib/agents/draft-saves";
import { ErrorNotice } from "../admin/error-notice";
import { Button } from "../ui/button";
import { useArtifactPanel } from "./artifact-state";
import { ChatSessionContext, useKaijuExtras } from "./kaiju-runtime";
import { useThreadReadOnly } from "./use-thread-read-only";
import styles from "./chat.module.css";

/** The server's record of this call's save or proposal, once the call has a result. */
function useRecordedSave(toolCallId: string, done: boolean): RecordedAgentDraftSave | undefined {
  const teamId = useContext(ChatSessionContext)?.teamId;
  const threadId = useKaijuExtras()?.state.threadId ?? undefined;
  const [save, setSave] = useState<RecordedAgentDraftSave | undefined>(undefined);
  useEffect(() => {
    if (!done || !teamId || !threadId) return;
    let live = true;
    void recordedAgentDraftSaves(teamId, threadId).then((res) => {
      if (live && res.ok) setSave(res.data.find((s) => s.toolCallId === toolCallId));
    });
    return () => {
      live = false;
    };
  }, [teamId, threadId, toolCallId, done]);
  return save;
}

/**
 * The card under an `edit_agent_draft` call (KOBE-1035, spec 5.4, 5.10): **Agent draft saved**
 * (the first save, whose builder tab opened beside the chat) or **updated** with **Review in
 * builder**; or a **Proposed agent** from this conversation, which the member reads before
 * anything is saved, with **Save draft** and **Discard** (AB-16). Built only from the server's
 * own record, so it shows on a reloaded thread as well as live. A reader of a shared conversation
 * sees the card without its actions.
 */
export function AgentDraftCard({
  toolCallId,
  done,
}: {
  readonly toolCallId: string;
  readonly done: boolean;
}) {
  const save = useRecordedSave(toolCallId, done);
  if (!save) return null;
  return save.status === "proposal" && save.proposal ? (
    <ProposalCard toolCallId={toolCallId} name={save.name} proposal={save.proposal} />
  ) : (
    <SavedCard save={save} />
  );
}

function SavedCard({ save }: { readonly save: RecordedAgentDraftSave }) {
  const panel = useArtifactPanel();
  const readOnly = useThreadReadOnly();
  const created = save.status === "created";
  const agentId = save.agentId;
  return (
    <div className={`${styles.fileCard} kaiju-panel`}>
      <BotIcon aria-hidden className="size-4" />
      <div className={styles.fileInfo}>
        <span className={styles.fileName}>
          Agent draft {created ? "saved" : "updated"}: {save.name}
        </span>
        <span className={styles.fileMeta}>
          Nobody else runs it until you publish it from the builder.
        </span>
      </div>
      {panel && !readOnly && agentId !== undefined && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`${created ? "Open beside chat" : "Review in builder"}: ${save.name}`}
          onClick={() => panel.openAgent(agentId)}
        >
          {created ? "Open beside chat" : "Review in builder"}
        </Button>
      )}
    </div>
  );
}

/** The settings a proposal carries, in words (the member keeps or drops each by saving). */
function proposalSettings(p: Camelized<AgentDraftProposal>): readonly [string, string][] {
  const fm = p.frontmatter as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const tools = (fm["tools"] ?? {}) as Record<string, unknown>;
  const skills = fm["skills"];
  const rows: [string, string][] = [];
  const add = (label: string, value: string) => {
    if (value !== "") rows.push([label, value]);
  };
  add("Description", typeof fm["description"] === "string" ? fm["description"] : "");
  add("Icon", typeof fm["icon"] === "string" ? fm["icon"] : "");
  add("Model", typeof fm["model"] === "string" ? fm["model"] : "");
  add("Starters", list(fm["starters"]).join("; "));
  add(
    "Skills",
    list(Array.isArray(skills) ? skills : (skills as { names?: unknown } | undefined)?.names).join(
      ", ",
    ),
  );
  add(
    "Connectors",
    fm["connectors"] === "all" ? "All connectors" : list(fm["connectors"]).join(", "),
  );
  add("Allowed tools", list(tools["allow"]).join(", "));
  add("Denied tools", list(tools["deny"]).join(", "));
  add("Approval mode", typeof fm["approval_mode"] === "string" ? fm["approval_mode"] : "");
  add("Memory", p.memory ?? "");
  return rows;
}

function ProposalCard({
  toolCallId,
  name,
  proposal,
}: {
  readonly toolCallId: string;
  readonly name: string;
  readonly proposal: Camelized<AgentDraftProposal>;
}) {
  const panel = useArtifactPanel();
  const readOnly = useThreadReadOnly();
  const session = useContext(ChatSessionContext);
  const threadId = useKaijuExtras()?.state.threadId ?? null;
  const [outcome, setOutcome] = useState<ProposalOutcome | null>(() =>
    threadId === null ? null : readProposalOutcome(threadId, toolCallId),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const settle = (next: ProposalOutcome) => {
    setOutcome(next);
    if (threadId !== null) writeProposalOutcome(threadId, toolCallId, next);
  };
  const saveDraft = async () => {
    if (!session) return;
    setPending(true);
    setError(null);
    const res = await saveProposal(session.teamId, proposal);
    setPending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    settle({ saved: res.data.agent.id });
    if (res.data.memoryFailed)
      setNote("Saved, but its memory setting couldn't be set: set it in the builder.");
    panel?.openAgent(res.data.agent.id);
  };
  const headingId = `agent-proposal-${toolCallId}`;
  return (
    <section aria-labelledby={headingId} className={`${styles.fileCard} kaiju-panel flex-wrap`}>
      <BotIcon aria-hidden className="size-4" />
      <div className={styles.fileInfo}>
        <h3 id={headingId} className={`${styles.fileName} m-0 text-sm`}>
          Proposed agent: {name}
        </h3>
        <span className={styles.fileMeta}>
          {outcome === null
            ? "Nothing is saved yet. Read it, then save it as your personal draft or discard it."
            : "saved" in outcome
              ? "Saved as your personal draft."
              : "Discarded. Nothing was saved."}
        </span>
        <dl className="m-0 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-sm">
          {proposalSettings(proposal).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="font-medium">{label}</dt>
              <dd className="m-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <details className="mt-1 text-sm">
          <summary>Instructions</summary>
          <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap">{proposal.prompt}</pre>
        </details>
        {error && <ErrorNotice error={error} />}
        {note && (
          <p role="status" className="m-0 text-sm">
            {note}
          </p>
        )}
      </div>
      {!readOnly && outcome === null && (
        <div className="flex gap-2">
          <Button size="sm" disabled={pending} onClick={() => void saveDraft()}>
            Save draft
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => settle({ discarded: true })}
          >
            Discard
          </Button>
        </div>
      )}
      {!readOnly && outcome !== null && "saved" in outcome && panel && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Open beside chat: ${name}`}
          onClick={() => panel.openAgent(outcome.saved)}
        >
          Open beside chat
        </Button>
      )}
    </section>
  );
}
