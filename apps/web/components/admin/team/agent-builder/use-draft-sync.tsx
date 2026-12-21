"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentDetail } from "../../../../lib/admin/api/team/agent-builder";
import type { ApiError } from "../../../../lib/api/client";
import { staleDraft, undoAgentDraft, type DraftTarget } from "../../../../lib/agents/draft-api";
import { ErrorNotice } from "../../error-notice";
import { AuthorNotice, authorNoticeText } from "./author-notice";
import { baselineOf, type Baseline } from "./builder-model";
import { ConflictBox, conflictFields, withField, type ConflictField } from "./conflict-box";
import { DraftRevisions } from "./draft-history";
import { PendingChanges } from "./pending-changes";
import { useAgentDraft } from "./use-agent-draft";

interface Conflict {
  readonly mine: Baseline;
  readonly fields: readonly ConflictField[];
}

/**
 * The shared editor's live draft (KOBE-1031, spec 5.1, 5.2, 5.5) for an agent the viewer edits:
 * revisions with diffs and Undo (History), pending widenings with Confirm / Dismiss
 * (Capabilities), the newest change by Kaiju or a co-editor above the sections (and in the
 * polite live region), the conflict box after a stale save, and the editor kept current: when the
 * draft moves on and the form has no unsaved edit, the current draft is read and shown.
 */
export function useDraftSync({
  target,
  agent,
  viewerId,
  form,
  prompt,
  memory,
  dirty,
  read,
  apply,
  edit,
}: {
  /** Null: no live draft (a new agent, a read-only view). */
  readonly target: DraftTarget | null;
  readonly agent: AgentDetail | null;
  readonly viewerId: string;
  readonly form: Baseline["form"];
  readonly prompt: string;
  readonly memory: Baseline["memory"];
  readonly dirty: boolean;
  /** Reads the agent again (the current draft). */
  readonly read: () => Promise<AgentDetail | null>;
  /** Shows a draft from the server (with a notice), dropping unsaved edits. */
  readonly apply: (agent: AgentDetail, notice?: string) => void;
  /** Puts values back into the form (Re-apply). */
  readonly edit: (next: Baseline) => void;
}) {
  const draft = useAgentDraft(target, agent?.revision ?? null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [undoError, setUndoError] = useState<ApiError | null>(null);
  const live = draft.live;
  const reading = useRef(false);
  const callbacks = useRef({ read, apply });
  callbacks.current = { read, apply };

  // The draft moved on elsewhere: show it unless the form holds unsaved edits (a save then gets
  // the conflict box).
  const behind = live !== null && agent !== null && live.rev > agent.revision;
  useEffect(() => {
    if (!behind || dirty || reading.current) return;
    reading.current = true;
    void callbacks.current
      .read()
      .then((next) => {
        if (next) callbacks.current.apply(next);
      })
      .finally(() => {
        reading.current = false;
      });
  }, [behind, dirty]);

  /** A save answered 409 `stale_revision`: show the current draft, keep the edits aside. */
  function onSaveError(error: ApiError): boolean {
    const current = staleDraft(error);
    if (!current) return false;
    const mine = { form, prompt, memory };
    const fields = conflictFields(mine, baselineOf(current));
    apply(current);
    setConflict(fields.length > 0 ? { mine, fields } : null);
    return true;
  }

  const current = useMemo(() => ({ form, prompt, memory }), [form, prompt, memory]);
  const dropField = (field: ConflictField) =>
    setConflict((c) => {
      if (!c) return null;
      const fields = c.fields.filter((f) => f !== field);
      return fields.length > 0 ? { ...c, fields } : null;
    });

  const revision = live?.revision ?? null;
  const agentTurn = live?.agent_turn ?? draft.data?.agentTurn ?? false;
  const announce = authorNoticeText(revision, viewerId);

  const undo = async () => {
    if (!target || !agent) return;
    setUndoError(null);
    const res = await undoAgentDraft(target, agent);
    if (res.ok) apply(res.data.agent, `Put back revision ${res.data.restoredFrom}.`);
    else setUndoError(res.error);
  };

  const notices: ReactNode =
    target && agent ? (
      <>
        <AuthorNotice
          target={target}
          revision={revision}
          viewerId={viewerId}
          agentTurn={agentTurn}
          canUndo={!dirty && revision !== null && revision.rev > 1}
          onUndo={() => void undo()}
        />
        {undoError && <ErrorNotice error={undoError} />}
        {conflict && (
          <ConflictBox
            mine={conflict.mine}
            current={current}
            fields={conflict.fields}
            onReapply={(f) => {
              edit(withField(current, conflict.mine, f));
              dropField(f);
            }}
            onDrop={dropField}
          />
        )}
      </>
    ) : null;

  const pending: ReactNode =
    target && agent && draft.data ? (
      <PendingChanges
        target={target}
        agent={agent}
        held={draft.data.held}
        onAgent={(next, notice) => apply(next, notice)}
      />
    ) : null;

  const revisions: ReactNode =
    target && agent ? (
      <DraftRevisions
        target={target}
        draft={draft}
        agent={agent}
        viewerId={viewerId}
        dirty={dirty}
        onAgent={(next, notice) => apply(next, notice)}
      />
    ) : null;

  // The newest kept revision, live (KOBE-1035: the sheet counts Kaiju's while it is hidden).
  return { notices, pending, revisions, announce, onSaveError, latest: revision };
}
