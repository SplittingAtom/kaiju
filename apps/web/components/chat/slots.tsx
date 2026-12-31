"use client";

/**
 * Extension points of the message renderer for later tickets. Each slot is one component in one
 * place, so a ticket replaces its own entry without touching the renderer:
 *
 * - `ApprovalSlot` (KOBE-37): `approval.requested` / `approval.resolved` on a tool call: the
 *   approval card (`approval-card.tsx`: tool, input, risk, Allow/Deny, remember), which posts
 *   `POST /v1/approvals/{id}`.
 * - `ArtifactSlot` (KOBE-55): `artifact.created` / `artifact.updated`, on a tool call or on its own
 *   (run notice). The notice has an Open button for the artifact panel (KOBE-130).
 * - `FileCard` (KOBE-152, `file-card.tsx`): `file.shared`, a download card.
 * - `NoticeSlot`: run-level notices not tied to a tool call (`egress.blocked`, `steer.applied`,
 *   `memory.updated` (KOBE-158: the chip with Undo), `context.omitted` (KOBE-77), artifacts and files shared outside a tool call).
 *   Each one can be closed by the viewer (KOBE-468, `closable-notice.tsx`).
 */
import { useContext } from "react";
import type { KaijuEventPayload } from "@kaiju/protocol";
import type { RunNotice, ToolActivity } from "../../lib/chat/live";
import { isNestedCall } from "../../lib/chat/nested-calls";
import { ApprovalCard } from "./approval-card";
import { ApprovalBatchBar, waitingApprovals } from "./approval-batch";
import { OpenArtifactButton } from "./canvas-panel";
import { ClosableNotice } from "./closable-notice";
import { FileCard } from "./file-card";
import { ConnectedEgressNotice } from "./egress-notice";
import { MemoryNotice } from "./memory-notice";
import { OmissionNotice } from "./omission-notice";
import { ChatSessionContext, useKaijuExtras } from "./kaiju-runtime";
import styles from "./chat.module.css";

export function ApprovalSlot({ tool }: { readonly tool: ToolActivity }) {
  const session = useContext(ChatSessionContext);
  const extras = useKaijuExtras();
  const readOnly = extras?.state.summary?.readOnly === true;
  const live = extras?.state.live;
  const requested = tool.approvalRequested;
  if (!requested) return null;
  // KOBE-1116 (AC-6): with 2+ of the run's approvals waiting, the bar sits above the first one.
  const inLiveRun = live?.tools[requested.tool_call_id]?.approvalRequested !== undefined;
  const waiting = live && inLiveRun && !readOnly ? waitingApprovals(live.tools, Date.now()) : [];
  const api = session?.api;
  return (
    <>
      {live && inLiveRun && api && !readOnly && (
        <ApprovalBatchBar
          runId={live.runId}
          waiting={waiting}
          api={api}
          first={waiting[0]?.approval_id === requested.approval_id}
        />
      )}
      <ApprovalCard
        key={requested.approval_id}
        requested={requested}
        resolved={tool.approvalResolved}
        api={api}
        readOnly={readOnly}
        inScript={isNestedCall(tool)}
      />
    </>
  );
}

type ArtifactPayload =
  KaijuEventPayload<"artifact.created"> | KaijuEventPayload<"artifact.updated">;

export function ArtifactSlot({ artifact }: { readonly artifact: ArtifactPayload }) {
  const title = artifact.title?.trim() || "Untitled artifact";
  return (
    <p className={styles.notice}>
      {artifact.version === 1
        ? "Artifact created"
        : `Artifact updated (version ${artifact.version})`}
      : {title}
      <OpenArtifactButton id={artifact.artifact_id} title={title} />
    </p>
  );
}

/**
 * Identifies a notice's event for closing it (KOBE-468): run id and seq, or for a blocked domain
 * (one notice per domain and run, `live.ts`) the domain.
 */
export function noticeCloseId(notice: RunNotice): string {
  return notice.type === "egress.blocked"
    ? `${notice.run_id}:egress:${notice.payload.domain}`
    : `${notice.run_id}:${notice.seq}`;
}

export function NoticeSlot({ notice }: { readonly notice: RunNotice }) {
  if (notice.type === "egress.blocked") {
    return (
      <EgressBlocked
        payload={notice.payload}
        blockedAt={notice.ts}
        closeId={noticeCloseId(notice)}
      />
    );
  }
  return (
    <ClosableNotice id={noticeCloseId(notice)}>
      <NoticeBody notice={notice} />
    </ClosableNotice>
  );
}

function NoticeBody({
  notice,
}: {
  readonly notice: Exclude<RunNotice, { type: "egress.blocked" }>;
}) {
  switch (notice.type) {
    case "context.omitted":
      return <OmissionNotice payload={notice.payload} />;
    case "steer.applied":
      return <p className={styles.notice}>Steered: “{notice.payload.content}”</p>;
    case "memory.updated":
      return <MemoryNotice payload={notice.payload} />;
    case "artifact.created":
    case "artifact.updated":
      return <ArtifactSlot artifact={notice.payload} />;
    case "file.shared":
      return <FileCard file={notice.payload} />;
  }
}

/** U12: a blocked domain is a clear notice with Request access (KOBE-39, egress-notice.tsx). */
export function EgressBlocked({
  payload,
  blockedAt,
  closeId,
}: {
  readonly payload: KaijuEventPayload<"egress.blocked">;
  /** The event's server time: a decision older than the block is not shown as its answer (KOBE-609). */
  readonly blockedAt?: string | undefined;
  /** The event's id: the viewer can close the notice (KOBE-468). */
  readonly closeId?: string | undefined;
}) {
  return <ConnectedEgressNotice payload={payload} blockedAt={blockedAt} closeId={closeId} />;
}

export { FileCard as FileSlot };
