"use client";

/*
 * Vendored from assistant-ui/tool-ui's Approval Card (KOBE-1116):
 * https://github.com/assistant-ui/tool-ui/blob/5ddabe9fd301f263efe01e06bf4f11ea6a705dd2/apps/www/components/tool-ui/approval-card/approval-card.tsx
 * Changed for Kaiju (keep the upstream shape so later tool-ui changes can be diffed in):
 * - themed with Kaiju's tokens (card, border, muted, the status colours; thin borders, Kaiju radii),
 *   full width of the message column instead of `max-w-md`;
 * - the card is a labelled `group`, not a `dialog` (it is not modal and holds no focus trap), and
 *   Escape no longer denies: a signed decision is never made by a stray key;
 * - an icon component instead of a lucide name lookup (which bundles every icon);
 * - Kaiju slots: rich title and description, body `children`, replaceable `actions`, a `footer`,
 *   a ref and data attributes on the card; the receipt gains `expired`, a label, tags and Show
 *   details (`receiptDetails`);
 * - the shared ActionButtons are replaced by two Kaiju buttons (same order: cancel, confirm);
 * - a metadata value keeps its line breaks, up to three lines, instead of one truncated line
 *   (KOBE-1151).
 *
 * MIT License
 *
 * Copyright (c) 2025 AgentbaseAI Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import * as React from "react";
import { Check, ChevronDown, Clock, X } from "lucide-react";
import { Button } from "../../ui/button";
import { cn, Separator } from "./_adapter";
import type { ApprovalCardProps, ApprovalDecision } from "./schema";

interface ApprovalCardReceiptProps {
  id: string;
  title: string;
  choice: ApprovalDecision;
  actionLabel?: string;
  className?: string | undefined;
  tags?: readonly string[];
  details?: React.ReactNode;
  cardRef?: React.Ref<HTMLElement>;
  dataAttributes?: Readonly<Record<string, string>>;
}

const RECEIPT_LABEL: Record<ApprovalDecision, string> = {
  approved: "Approved",
  denied: "Denied",
  expired: "Expired",
};

const RECEIPT_ICON: Record<ApprovalDecision, React.ComponentType<{ className?: string }>> = {
  approved: Check,
  denied: X,
  expired: Clock,
};

const RECEIPT_TONE: Record<ApprovalDecision, string> = {
  approved: "text-status-done",
  denied: "text-status-failed",
  expired: "text-muted-foreground",
};

function ApprovalCardReceipt({
  id,
  title,
  choice,
  actionLabel,
  className,
  tags,
  details,
  cardRef,
  dataAttributes,
}: ApprovalCardReceiptProps) {
  const displayLabel = actionLabel ?? RECEIPT_LABEL[choice];
  const Icon = RECEIPT_ICON[choice];
  const [open, setOpen] = React.useState(false);
  const detailsId = `${id}-details`;

  return (
    <div
      ref={cardRef as React.Ref<HTMLDivElement>}
      tabIndex={-1}
      className={cn(
        "my-1 flex w-full min-w-0 flex-col outline-none",
        "text-foreground",
        "motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.16,1,0.3,1)] motion-safe:fill-mode-both",
        className,
      )}
      data-slot="approval-card"
      data-tool-ui-id={id}
      data-receipt="true"
      data-choice={choice}
      role="group"
      aria-label={`${displayLabel}: ${title}`}
      {...dataAttributes}
    >
      <div className="bg-card/60 flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-1.5">
        <span
          className={cn(
            "bg-muted flex size-6 shrink-0 items-center justify-center rounded-full",
            RECEIPT_TONE[choice],
          )}
        >
          <Icon className="size-3.5" aria-hidden />
        </span>
        <span className="text-sm font-medium">{displayLabel}</span>
        <span className="text-muted-foreground min-w-0 truncate font-mono text-sm">{title}</span>
        {tags?.map((tag) => (
          <span key={tag} className="text-muted-foreground rounded-full border px-2 text-xs">
            {tag}
          </span>
        ))}
        {details !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ms-auto"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
          >
            {open ? "Hide details" : "Show details"}
            <ChevronDown
              aria-hidden
              className={cn(
                "transition-transform motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </Button>
        )}
      </div>
      {details !== undefined && open && (
        <div id={detailsId} className="flex flex-col gap-2 px-3 pt-2 text-sm">
          {details}
        </div>
      )}
    </div>
  );
}

export function ApprovalCard({
  id,
  title,
  description,
  iconComponent,
  metadata,
  variant,
  confirmLabel,
  cancelLabel,
  className,
  choice,
  onConfirm,
  onCancel,
  titleContent,
  descriptionContent,
  children,
  actions,
  footer,
  cardRef,
  dataAttributes,
  receiptLabel,
  receiptTags,
  receiptDetails,
}: ApprovalCardProps) {
  const resolvedVariant = variant ?? "default";
  const resolvedConfirmLabel = confirmLabel ?? "Approve";
  const resolvedCancelLabel = cancelLabel ?? "Deny";
  const Icon = iconComponent ?? null;

  const isDestructive = resolvedVariant === "destructive";
  const hasDescription = description !== undefined || descriptionContent !== undefined;

  const viewKey = choice ? `receipt-${choice}` : "interactive";

  return (
    <div key={viewKey} className="contents">
      {choice ? (
        <ApprovalCardReceipt
          id={id}
          title={title}
          choice={choice}
          className={className}
          {...(receiptLabel === undefined ? {} : { actionLabel: receiptLabel })}
          {...(receiptTags === undefined ? {} : { tags: receiptTags })}
          {...(receiptDetails === undefined ? {} : { details: receiptDetails })}
          {...(cardRef === undefined ? {} : { cardRef })}
          {...(dataAttributes === undefined ? {} : { dataAttributes })}
        />
      ) : (
        <article
          ref={cardRef}
          tabIndex={-1}
          className={cn(
            "my-1 flex w-full min-w-0 scroll-my-4 flex-col gap-2 outline-none",
            "text-foreground",
            "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200",
            className,
          )}
          data-slot="approval-card"
          data-tool-ui-id={id}
          data-variant={resolvedVariant}
          role="group"
          aria-labelledby={`${id}-title`}
          aria-describedby={hasDescription ? `${id}-description` : undefined}
          {...dataAttributes}
        >
          <div
            className={cn(
              "bg-card flex w-full min-w-0 flex-col gap-3 rounded-xl border p-4 shadow-xs",
              isDestructive && "border-destructive/40",
            )}
          >
            <div className="flex items-start gap-3">
              {Icon && (
                <span
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-lg",
                    isDestructive
                      ? "bg-destructive/10 text-destructive"
                      : "bg-status-attention-bg text-status-attention",
                  )}
                >
                  <Icon className="size-5" aria-hidden />
                </span>
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <h2 id={`${id}-title`} className="m-0 text-base leading-tight font-semibold">
                  {titleContent ?? title}
                </h2>
                {hasDescription && (
                  <div id={`${id}-description`} className="text-muted-foreground text-sm">
                    {descriptionContent ?? description}
                  </div>
                )}
              </div>
            </div>

            {metadata && metadata.length > 0 && (
              <>
                <Separator />
                <dl className="m-0 flex flex-col gap-1.5 text-sm">
                  {metadata.map((item, index) => (
                    <div key={index} className="flex min-w-0 justify-between gap-4">
                      <dt className="text-muted-foreground shrink-0">{item.key}</dt>
                      <dd
                        className="m-0 line-clamp-3 min-w-0 font-mono break-words whitespace-pre-wrap"
                        title={item.value}
                      >
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
            {children}
          </div>
          <div className="@container/actions flex flex-wrap items-center justify-end gap-2">
            {actions ?? (
              <>
                <Button type="button" variant="ghost" onClick={() => void onCancel?.()}>
                  {resolvedCancelLabel}
                </Button>
                <Button
                  type="button"
                  variant={isDestructive ? "destructive" : "default"}
                  onClick={() => void onConfirm?.()}
                >
                  {resolvedConfirmLabel}
                </Button>
              </>
            )}
          </div>
          {footer}
        </article>
      )}
    </div>
  );
}
