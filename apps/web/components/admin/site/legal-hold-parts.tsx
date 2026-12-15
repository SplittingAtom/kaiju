"use client";

import type {
  HoldDecision,
  LegalHold,
  SiteLegalHold,
} from "../../../lib/admin/api/site/legal-hold";
import {
  ShieldCheckIcon,
  ShieldOffIcon,
  Undo2Icon,
  UnlockIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { Badge, IconButton, RowActions, eventTrigger, type BadgeTone } from "../../ui/console";
import { DateTime } from "../parts";

/** Shared by the Workspace and Site-wide legal hold tables (KOBE-17, KOBE-647). */

export const STATUS_LABELS = {
  pending: "Waiting for approval",
  active: "In force",
  denied: "Denied",
  withdrawn: "Withdrawn",
  released: "Released",
} as const;

export const STATUS_TONES: Readonly<Record<LegalHold["status"], BadgeTone>> = {
  pending: "attention",
  active: "running",
  denied: "neutral",
  withdrawn: "neutral",
  released: "neutral",
};

export const DECISIONS: Record<
  HoldDecision,
  { readonly verb: string; readonly done: string; readonly tone: "primary" | "danger" }
> = {
  approve: {
    verb: "Place",
    done: "The hold is in force: purges of this data are suspended.",
    tone: "primary",
  },
  deny: { verb: "Deny", done: "Request denied.", tone: "danger" },
  withdraw: { verb: "Withdraw", done: "Request withdrawn.", tone: "danger" },
  "release/approve": {
    verb: "Release",
    done: "Released: purges of this data may resume.",
    tone: "danger",
  },
  "release/deny": {
    verb: "Deny the release of",
    done: "Release denied: the hold stays in force.",
    tone: "primary",
  },
  "release/withdraw": {
    verb: "Withdraw the release of",
    done: "Release request withdrawn: the hold stays in force.",
    tone: "primary",
  },
};

function approval(name: string, self: boolean, what: string): string {
  return self ? `${what} by ${name} alone (self-approved, flagged)` : `${what} by ${name}`;
}

export function HoldStatus({ hold }: { readonly hold: SiteLegalHold }) {
  return (
    <>
      <Badge tone={STATUS_TONES[hold.status]}>{STATUS_LABELS[hold.status]}</Badge>
      {hold.approvedBy && (
        <>
          <br />
          {approval(hold.approvedBy.name, hold.selfApproved, "Placed")}
        </>
      )}
      {hold.closedBy && (
        <>
          <br />
          {hold.status === "withdrawn" ? "Withdrawn" : "Denied"} by {hold.closedBy.name}
        </>
      )}
      {hold.release && (
        <>
          <br />
          <strong>Release requested</strong> by {hold.release.requestedBy?.name ?? "an admin"}:{" "}
          {hold.release.reason}
        </>
      )}
      {hold.releasedBy && (
        <>
          <br />
          {approval(hold.releasedBy.name, hold.releaseSelfApproved, "Released")}{" "}
          <DateTime value={hold.releasedAt} />
        </>
      )}
    </>
  );
}

/** A hold's row actions in the order shown (KOBE-997, LP-2): the decision, its icon, its words. */
export const BUTTONS: readonly {
  readonly allowed: keyof LegalHold["actions"];
  readonly decision: HoldDecision | "release";
  /** The confirmation's button ("Place", "Approve release"). */
  readonly label: string;
  /** The icon's accessible name and tooltip, naming the hold ("Place the hold on Finance"). */
  readonly name: (hold: string) => string;
  readonly icon: LucideIcon;
}[] = [
  {
    allowed: "approve",
    decision: "approve",
    label: "Place",
    name: (h) => `Place the hold on ${h}`,
    icon: ShieldCheckIcon,
  },
  {
    allowed: "deny",
    decision: "deny",
    label: "Deny",
    name: (h) => `Deny the hold on ${h}`,
    icon: XIcon,
  },
  {
    allowed: "withdraw",
    decision: "withdraw",
    label: "Withdraw",
    name: (h) => `Withdraw the hold request on ${h}`,
    icon: Undo2Icon,
  },
  {
    allowed: "requestRelease",
    decision: "release",
    label: "Ask to release",
    name: (h) => `Ask to release the hold on ${h}`,
    icon: UnlockIcon,
  },
  {
    allowed: "approveRelease",
    decision: "release/approve",
    label: "Approve release",
    name: (h) => `Approve the release of the hold on ${h}`,
    icon: ShieldOffIcon,
  },
  {
    allowed: "denyRelease",
    decision: "release/deny",
    label: "Deny release",
    name: (h) => `Deny the release of the hold on ${h}`,
    icon: XIcon,
  },
  {
    allowed: "withdrawRelease",
    decision: "release/withdraw",
    label: "Withdraw release",
    name: (h) => `Withdraw the release request on ${h}`,
    icon: Undo2Icon,
  },
];

/**
 * A hold's decisions as icon buttons (LP-2), shared by the Workspace and Site-wide tables:
 * placing, denying and withdrawing confirm first (`onDecide`); asking to release opens the
 * release form in the side panel (`onRelease`). Ending or refusing protection (deny, withdraw,
 * release) is the danger colour.
 */
export function HoldActions<H extends SiteLegalHold>({
  hold,
  name,
  pending,
  onDecide,
  onRelease,
}: {
  readonly hold: H;
  /** The hold in words ("Finance (Whole team)", "the Site-wide hold requested by Ivy"). */
  readonly name: string;
  readonly pending: boolean;
  readonly onDecide: (
    hold: H,
    decision: HoldDecision,
    label: string,
    trigger: HTMLElement | null,
  ) => void;
  readonly onRelease: (hold: H, trigger: HTMLElement | null) => void;
}) {
  return (
    <RowActions>
      {BUTTONS.filter((b) => hold.actions[b.allowed]).map((b) => {
        const decision = b.decision;
        return (
          <IconButton
            key={b.allowed}
            icon={b.icon}
            label={b.name(name)}
            variant={
              decision === "release" || DECISIONS[decision].tone === "primary"
                ? "default"
                : "danger"
            }
            disabled={pending}
            onClick={(e) =>
              decision === "release"
                ? onRelease(hold, eventTrigger(e))
                : onDecide(hold, decision, b.label, eventTrigger(e))
            }
          />
        );
      })}
    </RowActions>
  );
}
