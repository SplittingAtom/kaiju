"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { AgentDetail } from "../../../lib/admin/api/team/agent-builder";
import type { ApiError } from "../../../lib/api/client";
import { agentPageHref } from "../../../lib/agents/redirects";
import {
  AGENT_HELPERS,
  HELPER_LABELS,
  HELPER_SECTION,
  helperRequest,
} from "../../../lib/agents/helper-requests";
import { ErrorNotice } from "../../admin/error-notice";
import { useNavigate } from "../../shell/use-navigate";
import { Button } from "../../ui/console";

/**
 * The agent builder beside a chat (KOBE-1035, spec 5.3, AB-12, AB-22): what the shared editor's
 * page needs to render in the artifact column instead of as a page. The column's heading names the
 * agent (the tab is labelled by it), **Open full editor** switches to the Agents page editor of
 * the same draft, the helpers put requests in this conversation's composer, and on a narrow
 * screen (the sheet) **Back to chat** leads back, counting Kaiju's changes made meanwhile.
 */
export interface ColumnFrame {
  /** The tab panel's heading id (the column is labelled by it). */
  readonly titleId: string;
  /** The agent's name, for the tab. */
  readonly onTitle: (name: string) => void;
  /** Closes this tab (the agent is gone or no longer the member's to edit). */
  readonly onClose: () => void;
  /** Puts a request in the conversation's composer; false when no composer took it. */
  readonly ask?: ((text: string) => boolean) | undefined;
  /** Under 820 px: the sheet over the chat (null: the column beside it). */
  readonly sheet?: SheetState | undefined;
}

export interface SheetState {
  /** The sheet shows this tab now. */
  readonly shown: boolean;
  /** Back to chat: hides the sheet (focus returns to what opened it). */
  readonly back: () => void;
}

/** The full-width editor of the same draft: the Agents page (personal) or the team console. */
export function fullEditorHref(agent: Pick<AgentDetail, "id" | "scope">): string {
  return agent.scope === "team"
    ? `/admin/team/agents/${encodeURIComponent(agent.id)}`
    : agentPageHref(agent.id);
}

/** The column's heading row: the agent's name, Back to chat on the sheet, Open full editor. */
export function ColumnHeader({
  frame,
  agent,
  agentChanges,
}: {
  readonly frame: ColumnFrame;
  readonly agent: AgentDetail | null;
  /** Kaiju's revisions since the sheet was last shown (counted only on the sheet). */
  readonly agentChanges: number;
}) {
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = frame.sheet?.shown === true;
  // AB-22: focus moves to the sheet's heading when it opens (after the column takes it).
  useEffect(() => {
    if (!shown) return;
    const id = requestAnimationFrame(() => heading.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [shown]);
  const name = agent?.name;
  const onTitle = frame.onTitle;
  useEffect(() => {
    if (name !== undefined) onTitle(name);
  }, [name, onTitle]);
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {frame.sheet && (
        <Button size="sm" onClick={frame.sheet.back}>
          Back to chat
          {agentChanges > 0 && (
            <span>
              {" "}
              ({agentChanges} {agentChanges === 1 ? "change" : "changes"} by Kaiju)
            </span>
          )}
        </Button>
      )}
      <h2
        id={frame.titleId}
        ref={heading}
        tabIndex={-1}
        className="m-0 min-w-0 flex-1 truncate text-base font-semibold outline-none"
      >
        {name ?? "Agent draft"}
      </h2>
      {agent && (
        <Button size="sm" onClick={() => navigate(fullEditorHref(agent))}>
          Open full editor
        </Button>
      )}
    </div>
  );
}

/** The tab while its agent loads or when it can't be shown (gone, or not the member's). */
export function ColumnFallback({
  frame,
  error,
}: {
  readonly frame: ColumnFrame;
  readonly error: ApiError | null;
}) {
  return (
    <div className="p-3">
      <h2 id={frame.titleId} className="m-0 mb-2 text-base font-semibold">
        Agent draft
      </h2>
      {error === null ? (
        <p role="status">Loading the agent…</p>
      ) : (
        <>
          <ErrorNotice
            error={
              error.status === 404
                ? { ...error, message: "This agent was deleted, or you can no longer see it." }
                : error
            }
          />
          <Button size="sm" className="mt-2" onClick={frame.onClose}>
            Close this tab
          </Button>
        </>
      )}
    </div>
  );
}

const GROUP_LABEL = {
  instructions: "Ask Kaiju about the instructions",
  capabilities: "Ask Kaiju about the capabilities",
  test: "Ask Kaiju about tests",
} as const;

/**
 * A section's helpers (spec 5.11, AB-13) beside a chat: each puts its request in the composer for
 * the member to check and send; Kaiju's change then shows as a revision with Undo.
 */
export function HelperButtons({
  section,
  agent,
  ask,
  onAsked,
}: {
  readonly section: "instructions" | "capabilities" | "test";
  readonly agent: AgentDetail;
  readonly ask: (text: string) => boolean;
  readonly onAsked: (ok: boolean) => void;
}): ReactNode {
  const helpers = AGENT_HELPERS.filter((h) => HELPER_SECTION[h] === section);
  return (
    <div role="group" aria-label={GROUP_LABEL[section]} className="my-3 flex flex-wrap gap-2">
      {helpers.map((h) => (
        <Button
          key={h}
          type="button"
          size="sm"
          onClick={() => onAsked(ask(helperRequest(h, agent)))}
        >
          {HELPER_LABELS[h]}
        </Button>
      ))}
    </div>
  );
}
