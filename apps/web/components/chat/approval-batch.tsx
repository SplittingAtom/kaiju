"use client";

import { useEffect, useId, useState } from "react";
import type { KaijuEventPayload } from "@kaiju/protocol";
import type { ToolActivity } from "../../lib/chat/live";
import type { ChatApi } from "../../lib/chat/api";
import type { RememberOptions } from "../../lib/chat/types";
import { Button } from "../ui/button";
import { escapedToolName } from "./approval-card-parts";
import styles from "./chat.module.css";

type Requested = KaijuEventPayload<"approval.requested">;

/** The run's approvals still waiting for an answer, in call order (the batch bar's list). */
export function waitingApprovals(
  tools: Readonly<Record<string, ToolActivity>>,
  now: number,
): Requested[] {
  return Object.values(tools).flatMap((t) =>
    t.approvalRequested !== undefined &&
    t.approvalResolved === undefined &&
    Date.parse(t.approvalRequested.expires_at) > now
      ? [t.approvalRequested]
      : [],
  );
}

type BatchApi = Pick<ChatApi, "decideApproval"> &
  Partial<Pick<ChatApi, "rememberOptions" | "approveAll">>;

/** Whether the server's "approve all" set is exactly the cards the member sees waiting. */
function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

function useApproveAll(api: BatchApi, firstId: string, count: number, enabled: boolean) {
  const [options, setOptions] = useState<RememberOptions | undefined>(undefined);
  useEffect(() => {
    const load = api.rememberOptions;
    if (!load || !enabled) return;
    let live = true;
    load(firstId)
      .then((res) => {
        if (live && res.ok) setOptions(res.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // `count`: a call that joins or leaves the waiting set asks the server again.
  }, [api, firstId, count, enabled]);
  return options;
}

/**
 * The batch bar (KOBE-1116, AC-6): with two or more approvals of the run waiting, one bar above
 * them, "N approvals waiting — Allow all / Deny all", that lists the tools before it acts. Each
 * card keeps its own buttons.
 *
 * - **Allow all** is the existing "Approve all waiting" (`POST /v1/approvals/approve-all`): offered
 *   only when the server's set for the run is exactly the cards shown (it never includes admin
 *   changes, destructive or open-world tools); the server signs each on its own.
 * - **Deny all** answers each card with the ordinary single deny (`POST /v1/approvals/{id}`), one
 *   after another: each denial is recorded and audited on its own, exactly as Deny on its card.
 *   No new server path and no bypass.
 *
 * Every waiting card's slot renders it; only the first waiting card's shows the bar. The slot that
 * started an action keeps showing it (busy, then any error) while the cards resolve under it.
 */
export function ApprovalBatchBar({
  runId,
  waiting,
  api,
  first: isFirst,
}: {
  readonly runId: string;
  readonly waiting: readonly Requested[];
  readonly api: BatchApi;
  /** This slot's card is the first one waiting. */
  readonly first: boolean;
}) {
  const ids = useId();
  const first = waiting[0];
  const shown = isFirst && waiting.length >= 2;
  const options = useApproveAll(api, first?.approval_id ?? "", waiting.length, shown);
  const [confirm, setConfirm] = useState<"allow" | "deny" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!shown && !busy && error === null) return null;
  if (!shown) {
    return (
      <div className="my-1 flex flex-wrap items-center gap-2" data-kaiju-approval-batch="">
        {error !== null ? (
          <>
            <p className={styles.errorText} role="alert">
              {error}
            </p>
            <Button type="button" size="xs" variant="ghost" onClick={() => setError(null)}>
              Dismiss
            </Button>
          </>
        ) : (
          <p className={styles.hint} role="status">
            Answering the waiting approvals…
          </p>
        )}
      </div>
    );
  }
  const waitingIds = waiting.map((w) => w.approval_id);
  const serverIds = options?.approveAll?.approvalIds ?? [];
  const canAllowAll =
    api.approveAll !== undefined && options?.runId === runId && sameSet(serverIds, waitingIds);
  const allowAllReason = canAllowAll
    ? null
    : (options?.approveAllReason ??
      "Some of these need their own decision: answer them on their cards.");

  const allowAll = async () => {
    if (!api.approveAll || !canAllowAll) return;
    setBusy(true);
    setError(null);
    const res = await api.approveAll(runId, waitingIds);
    setBusy(false);
    setConfirm(null);
    if (!res.ok) setError(res.error.message);
  };
  const denyAll = async () => {
    setBusy(true);
    setError(null);
    let denied = 0;
    let failure: string | null = null;
    for (const id of waitingIds) {
      const res = await api.decideApproval(id, { decision: "deny" });
      if (res.ok) denied += 1;
      else failure ??= res.error.message;
    }
    setBusy(false);
    setConfirm(null);
    if (failure !== null) setError(`Denied ${denied} of ${waitingIds.length}. ${failure}`);
  };

  return (
    <section
      className="bg-card my-1 flex flex-col gap-2 rounded-xl border px-4 py-3 text-sm"
      role="group"
      aria-labelledby={`${ids}-title`}
      data-kaiju-approval-batch=""
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`${ids}-title`} className="m-0 me-auto text-sm font-semibold">
          {waiting.length} approvals waiting
        </h2>
        <Button
          type="button"
          size="sm"
          onClick={() => setConfirm("allow")}
          disabled={busy || !canAllowAll}
          aria-describedby={allowAllReason === null ? undefined : `${ids}-why`}
        >
          Allow all
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setConfirm("deny")}
          disabled={busy}
        >
          Deny all
        </Button>
      </div>
      {allowAllReason !== null && options !== undefined && (
        <p id={`${ids}-why`} className={styles.hint}>
          {allowAllReason}
        </p>
      )}
      {confirm !== null && (
        <div
          className="flex flex-col gap-2"
          role="group"
          aria-label={confirm === "allow" ? "Allow all waiting" : "Deny all waiting"}
        >
          <p className="m-0">
            {confirm === "allow"
              ? `Allow all ${waiting.length}? Each runs exactly as shown on its own card, and each is signed and recorded separately.`
              : `Deny all ${waiting.length}? None of them runs; each denial is recorded separately.`}
          </p>
          <ul className="m-0 ps-5" aria-label="Waiting tools">
            {waiting.map((w) => (
              <li key={w.approval_id} className={styles.toolName}>
                {escapedToolName(w.tool)}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant={confirm === "allow" ? "default" : "destructive"}
              onClick={() => void (confirm === "allow" ? allowAll() : denyAll())}
              disabled={busy}
            >
              {confirm === "allow" ? `Allow all ${waiting.length}` : `Deny all ${waiting.length}`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setConfirm(null)}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error !== null && (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
