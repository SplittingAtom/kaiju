"use client";

import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { Button } from "../../components/ui/button";

/** TS-6: the four kinds, each a small icon and an accent colour; never a coloured background. */
export type ToastKind = "success" | "info" | "warning" | "error";

const ICONS = {
  success: CircleCheckIcon,
  info: InfoIcon,
  warning: TriangleAlertIcon,
  error: CircleAlertIcon,
} as const;

/** The accent per kind, from the theme's status tokens (every preset, light and dark). */
const ACCENT: Record<ToastKind, string> = {
  success: "var(--kaiju-status-done)",
  info: "var(--kaiju-status-accent)",
  warning: "var(--kaiju-status-attention)",
  error: "var(--kaiju-status-failed)",
};

/**
 * One toast's face (KOBE-1115, TS-6), rendered by sonner (unstyled) for `lib/ui/toast.ts`: the
 * theme's popover surface, its thin border and text, a small icon and an accent stripe in the
 * kind's colour. No live region of its own: the toaster's region announces it once. While a fade
 * is due (`fadeMs`), it fades out over the last `fadeMs` after `visibleMs`.
 */
export function ToastCard({
  id,
  kind,
  title,
  description,
  actionLabel,
  onAction,
  onClose,
  onHover,
  visibleMs,
  fadeMs,
}: {
  readonly id: string;
  readonly kind: ToastKind;
  readonly title: string;
  readonly description?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onAction: () => void;
  readonly onClose: () => void;
  readonly onHover: (on: boolean) => void;
  readonly visibleMs: number;
  readonly fadeMs: number;
}) {
  const Icon = ICONS[kind];
  const style = {
    "--kaiju-toast-accent": ACCENT[kind],
    ...(fadeMs > 0
      ? { "--kaiju-toast-visible": `${visibleMs}ms`, "--kaiju-toast-fade": `${fadeMs}ms` }
      : {}),
  } as CSSProperties;
  return (
    <div
      data-kaiju-toast={kind}
      data-kaiju-toast-id={id}
      data-kaiju-toast-fading={fadeMs > 0 ? "" : undefined}
      style={style}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className="kaiju-toast bg-popover text-popover-foreground border-border flex w-full items-start gap-2 rounded-lg border border-s-[3px] border-s-(--kaiju-toast-accent) px-3 py-2 text-sm shadow-md"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-(--kaiju-toast-accent)" />
      <div className="min-w-0 flex-1">
        <p className="m-0 font-medium break-words">{title}</p>
        {description && (
          <p className="text-muted-foreground m-0 truncate text-xs" title={description}>
            {description}
          </p>
        )}
      </div>
      {actionLabel && (
        <Button type="button" size="xs" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Close"
        title="Close"
        className="-me-1"
        onClick={onClose}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}
