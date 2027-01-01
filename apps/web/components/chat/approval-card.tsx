"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ShieldAlertIcon, TriangleAlertIcon } from "lucide-react";
import type { KaijuEventPayload, RememberScope } from "@kaiju/protocol";
import type { ApiError } from "../../lib/api/client";
import type { ChatApi } from "../../lib/chat/api";
import { approvalVariant, summaryRows } from "../../lib/chat/approval-summary";
import { visible } from "../../lib/security/visible";
import { ApprovalCard as ToolUiApprovalCard } from "../tool-ui/approval-card";
import {
  AdminChange,
  ApprovalReasons,
  ApprovalTitleContent,
  ApprovedInput,
  ExactInput,
  escapedToolName,
} from "./approval-card-parts";
import { AllowButton } from "./approval-allow-button";
import { GitChange } from "./git-approval";
import { SharedFilesChange, sharedFilesChange } from "./shared-files-approval";
import { ApprovalViewNote } from "./approval-view-note";
import { ExactPattern, askedForUnattendedRun } from "./approval-remember";
import { useApprovalInput, useRememberOptions } from "./use-approval-card";
import { Button } from "../ui/button";
import styles from "./chat.module.css";

type Requested = KaijuEventPayload<"approval.requested">;
type Resolved = KaijuEventPayload<"approval.resolved">;

const EXPIRED_TEXT: Record<Exclude<Resolved["cause"], "user">, string> = {
  ttl: "The approval request expired after 1 hour without an answer. The tool did not run.",
  run_cancelled: "The run was stopped before you answered. The tool did not run.",
  run_interrupted: "The run was interrupted before you answered. The tool did not run.",
  budget_exhausted: "The budget is used up, so the request expired. The tool did not run.",
  run_failed: "The run failed before you answered. The tool did not run.",
};

/** KOBE-1076: a call inside a script ends with the script, or with the run it is in. */
const SCRIPT_ENDED_TEXT =
  "The script that made this call, or its run, ended before you answered. The tool did not run.";

/** Why the request ended, for the receipt's details (the stream's `approval.resolved`). */
export function resolvedText(resolved: Resolved, inScript = false): string {
  if (resolved.decision === "allowed") {
    return resolved.remembered
      ? "Approved and remembered. You can revoke it in My approvals."
      : "Approved.";
  }
  if (resolved.decision === "denied") return "Denied. The tool did not run.";
  if (inScript && resolved.cause === "run_interrupted") return SCRIPT_ENDED_TEXT;
  return EXPIRED_TEXT[resolved.cause === "user" ? "run_interrupted" : resolved.cause];
}

const RECEIPT_LABEL: Record<Resolved["decision"], string> = {
  allowed: "Allowed",
  denied: "Denied",
  expired: "Expired",
};

const CHOICE = { allowed: "approved", denied: "denied", expired: "expired" } as const;

export { visible };
export { pretty } from "./approval-card-parts";

/** Smooth unless the member asked for less motion. */
function scrollBehavior(): ScrollBehavior {
  const reduce =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return reduce ? "auto" : "smooth";
}

/** The message list follows the latest message (KOBE-288's `data-kaiju-follow`, use-follow.ts). */
function followsLatest(el: Element): boolean {
  return el.closest("[data-kaiju-follow]")?.getAttribute("data-kaiju-follow") === "pinned";
}

/**
 * Brings the first approval still waiting into view and moves focus to it (the steering panel's
 * Show button), so a keyboard or screen-reader user lands on the card.
 */
export function scrollToPendingApproval(root: ParentNode = document): void {
  const card = root.querySelector<HTMLElement>('[data-kaiju-approval="pending"]');
  if (!card) return;
  if (typeof card.scrollIntoView === "function") {
    card.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  }
  card.focus({ preventScroll: true });
}

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** The receipt's Show details: why it ended (how to revoke, why it expired) and the input. */
function ReceiptDetails({
  tool,
  input,
  reason,
}: {
  readonly tool: string;
  readonly input: unknown;
  readonly reason: string;
}) {
  const kept =
    input !== null && typeof input === "object" && Object.keys(input as object).length > 0;
  return (
    <>
      <p className="m-0">{reason}</p>
      {kept ? (
        <div className="bg-muted/40 max-h-48 overflow-auto rounded-md border px-2 py-1 text-xs">
          <ApprovedInput tool={tool} input={input} />
        </div>
      ) : (
        <p className={styles.hint}>
          The input isn&apos;t kept in this view. Your approvals are listed in My approvals.
        </p>
      )}
    </>
  );
}

/**
 * The approval card (spec U6, D29; look KOBE-1116 from assistant-ui's tool-ui Approval Card): tool,
 * risk, why it needs approval, a summary of the main arguments, the exact input that will run
 * (always shown), when it expires; a split Allow (its menu remembers a rule for exactly this tool
 * with a scope the server offers, optionally only this exact action; KOBE-289) and Deny. Once
 * answered, a one-line receipt with Show details. The server decides who may answer and signs
 * every approval over its stored canonical input; this card only asks and then waits for
 * `approval.resolved`. "Allow all / Deny all" is the batch bar above the cards (approval-batch.tsx).
 */
export function ApprovalCard({
  requested,
  resolved,
  api,
  now = () => Date.now(),
  readOnly = false,
  inScript = false,
}: {
  readonly requested: Requested;
  readonly resolved: Resolved | undefined;
  readonly api:
    | (Pick<ChatApi, "decideApproval" | "getApproval"> &
        Partial<Pick<ChatApi, "rememberOptions" | "compareApprovalFile">>)
    | undefined;
  readonly now?: () => number;
  /** The viewer reads a thread shared with them: the run's user decides, not them. */
  readonly readOnly?: boolean;
  /** A script made the call (KOBE-1076): the card says the decision is for this call only. */
  readonly inScript?: boolean;
}) {
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [sent, setSent] = useState<"allow" | "deny" | null>(null);
  const [exactChoice, setExactChoice] = useState(false);
  const [focusReceipt, setFocusReceipt] = useState(false);
  const approvalId = requested.approval_id;
  const card = useRef<HTMLElement>(null);
  // A Kaiju admin write (KOBE-623): never remembered, never in "Allow all".
  const admin = requested.admin;
  const expired = Date.parse(requested.expires_at) <= now();
  const askable = resolved === undefined && !expired && !readOnly;
  // A request that arrives is brought into view once (KOBE-301), only while the list follows the
  // latest message: a member reading further up keeps their place (KOBE-288), and the steering
  // panel's Show brings it (and focus) when they choose. Never for a reader, who cannot decide it.
  useEffect(() => {
    const el = card.current;
    if (askable && el !== null && followsLatest(el)) {
      el.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    }
  }, [approvalId, askable]);
  // The member's answer replaces the buttons: focus moves to the receipt, not to the page.
  useEffect(() => {
    if (focusReceipt) card.current?.focus({ preventScroll: true });
  }, [focusReceipt, sent, resolved]);
  const options = useRememberOptions(api, approvalId, askable, admin);
  const { input, inputState, retry } = useApprovalInput(
    api,
    approvalId,
    requested.input,
    resolved !== undefined,
  );
  const toolShown = escapedToolName(requested.tool);
  const variant = approvalVariant(requested);

  if (resolved || expired || sent) {
    const decision: Resolved["decision"] = resolved
      ? resolved.decision
      : sent === "allow"
        ? "allowed"
        : sent === "deny"
          ? "denied"
          : "expired";
    const reason = resolved
      ? resolvedText(resolved, inScript)
      : sent === "allow"
        ? "Approved. Waiting for the tool to run…"
        : sent === "deny"
          ? "Denied. The tool did not run."
          : "This approval request expired. The tool did not run.";
    return (
      <>
        <ToolUiApprovalCard
          id={ids}
          title={toolShown}
          choice={CHOICE[decision]}
          receiptLabel={RECEIPT_LABEL[decision]}
          receiptTags={resolved?.remembered === true ? ["remembered"] : []}
          receiptDetails={<ReceiptDetails tool={requested.tool} input={input} reason={reason} />}
          cardRef={card}
          dataAttributes={{ "data-kaiju-approval": "answered" }}
        />
        {resolved?.decision === "allowed" && (
          <ApprovalViewNote requested={requested} resolved={resolved} />
        )}
      </>
    );
  }
  // Destructive tools are never remembered (the server refuses it as well).
  const canRemember =
    !readOnly &&
    admin === undefined &&
    requested.risk !== "destructive" &&
    options?.canRemember === true &&
    options.choices.length > 0;
  const exact = options?.exactOnly === true || exactChoice;
  const decide = async (decision: "allow" | "deny", scope?: RememberScope) => {
    if (!api) return;
    setBusy(true);
    setError(null);
    const res = await api.decideApproval(approvalId, {
      decision,
      ...(decision === "allow" && canRemember && scope !== undefined
        ? {
            remember: {
              toolGlob: requested.tool,
              scope,
              ...(exact && options.exact !== null ? { exact: true } : {}),
            },
          }
        : {}),
    });
    setBusy(false);
    if (res.ok) {
      setSent(decision);
      setFocusReceipt(true);
    } else setError(res.error);
  };
  // Shared files have a summary of their own (KOBE-1211).
  const shared = inputState === "ready" ? sharedFilesChange(requested.tool, input) : undefined;
  const metadata = inputState === "ready" && shared === undefined ? summaryRows(input) : [];

  return (
    <ToolUiApprovalCard
      id={ids}
      title={`Approval needed to run ${toolShown}`}
      titleContent={<ApprovalTitleContent requested={requested} toolShown={toolShown} />}
      descriptionContent={<ApprovalReasons requested={requested} />}
      iconComponent={variant === "destructive" ? TriangleAlertIcon : ShieldAlertIcon}
      variant={variant}
      metadata={metadata}
      cardRef={card}
      className={readOnly ? undefined : "kaiju-panel"}
      dataAttributes={{ "data-kaiju-approval": "pending" }}
      actions={
        readOnly ? (
          <p className={styles.hint}>Waiting for the person who started the run to answer.</p>
        ) : (
          <>
            <span className={`${styles.hint} me-auto`}>
              Expires at {timeOf(requested.expires_at)}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void decide("deny")}
              disabled={busy || !api}
            >
              Deny
            </Button>
            <AllowButton
              variant={variant}
              disabled={busy || !api || inputState !== "ready"}
              options={canRemember ? options : undefined}
              exact={exact}
              exactForced={options?.exactOnly === true}
              onAllow={() => void decide("allow")}
              onRemember={(scope) => void decide("allow", scope)}
              onExact={setExactChoice}
            />
          </>
        )
      }
      footer={
        <>
          {!canRemember && options?.reason && !readOnly && (
            <p className={styles.hint}>{options.reason}</p>
          )}
          {error && (
            <p className={styles.errorText} role="alert">
              {error.message}
            </p>
          )}
        </>
      }
    >
      {inScript && (
        <p className={styles.hint}>
          A script the agent wrote makes this call and waits for your answer. Your decision is for
          this call only: the script&apos;s other calls are decided on their own.
        </p>
      )}
      {admin !== undefined && <AdminChange admin={admin} input={input} />}
      {requested.git !== undefined && <GitChange git={requested.git} />}
      {shared !== undefined && (
        <SharedFilesChange
          change={shared}
          approvalId={approvalId}
          api={readOnly ? undefined : api}
        />
      )}
      <ExactInput tool={requested.tool} input={input} state={inputState} onRetry={retry} />
      {canRemember && askedForUnattendedRun(requested.reasons) && (
        <p className={styles.hint}>
          A scheduled or automatic run of yours is going, and it doesn&apos;t use remembered
          approvals: Kaiju asks again for this tool until it ends.
        </p>
      )}
      {canRemember && exact && options.exact !== null && <ExactPattern exact={options.exact} />}
      <ApprovalViewNote requested={requested} resolved={undefined} />
    </ToolUiApprovalCard>
  );
}
