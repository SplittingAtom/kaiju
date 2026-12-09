"use client";

import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleHelpIcon,
  CircleXIcon,
  type LucideIcon,
} from "lucide-react";
import type { CheckStatus } from "../../lib/admin/api/summary";

/**
 * System health statuses as people read them (KOBE-852, KOBE-931): text and an icon shape,
 * never colour alone (WCAG 1.4.1). Shared by the Site home tile and the System health page.
 */
export const HEALTH_STATUS: Readonly<
  Record<
    CheckStatus,
    {
      readonly text: string;
      readonly icon: LucideIcon;
      /** Text colour of the mark. */
      readonly cls: string;
      /** Fill of a history cell. */
      readonly fill: string;
    }
  >
> = {
  green: { text: "OK", icon: CircleCheckIcon, cls: "text-status-done", fill: "bg-status-done" },
  yellow: {
    text: "Warning",
    icon: CircleAlertIcon,
    cls: "text-status-attention",
    fill: "bg-status-attention",
  },
  red: { text: "Problem", icon: CircleXIcon, cls: "text-status-failed", fill: "bg-status-failed" },
  unknown: {
    text: "Unknown",
    icon: CircleHelpIcon,
    cls: "text-console-muted",
    fill: "bg-console-muted",
  },
  not_configured: {
    text: "Not configured",
    icon: CircleDashedIcon,
    cls: "text-console-muted",
    fill: "bg-console-border",
  },
};

/** A status's words and colours; an unknown status (a newer server in a rollout) reads Unknown. */
export const statusMeta = (status: CheckStatus) => HEALTH_STATUS[status] ?? HEALTH_STATUS.unknown;

export function StatusMark({ status }: { readonly status: CheckStatus }) {
  // A status this build does not know (old and new pods mixed in a rollout or a rollback): Unknown.
  const s = statusMeta(status);
  const Icon = s.icon;
  return (
    <span className={`inline-flex items-center gap-1 ${s.cls}`}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span>{s.text}</span>
    </span>
  );
}
