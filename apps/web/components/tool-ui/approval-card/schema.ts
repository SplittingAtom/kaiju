/*
 * Vendored from assistant-ui/tool-ui (KOBE-1116):
 * https://github.com/assistant-ui/tool-ui/blob/5ddabe9fd301f263efe01e06bf4f11ea6a705dd2/apps/www/components/tool-ui/approval-card/schema.ts
 * Changed for Kaiju: the shared id/role schemas and the contract helper are inlined (Kaiju has no
 * tool-ui `shared/` folder), the decision gains `expired` (an approval nobody answered in time),
 * and the props gain Kaiju's slots (see approval-card.tsx).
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
import type { ComponentType, ReactNode, Ref } from "react";
import { z } from "zod";

const ToolUIIdSchema = z.string().min(1);
const ToolUIRoleSchema = z.enum(["information", "decision", "control", "state", "composite"]);

export const MetadataItemSchema = z.object({
  key: z.string().min(1),
  value: z.string(),
});

export type MetadataItem = z.infer<typeof MetadataItemSchema>;

export const ApprovalDecisionSchema = z.enum(["approved", "denied", "expired"]);

export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const SerializableApprovalCardSchema = z.object({
  id: ToolUIIdSchema,
  role: ToolUIRoleSchema.optional(),

  title: z.string().min(1),
  description: z.string().optional(),
  icon: z.string().optional(),
  metadata: z.array(MetadataItemSchema).optional(),

  variant: z.enum(["default", "destructive"]).optional(),

  confirmLabel: z.string().optional(),
  cancelLabel: z.string().optional(),

  choice: ApprovalDecisionSchema.optional(),
});

export type SerializableApprovalCard = z.infer<typeof SerializableApprovalCardSchema>;

export const parseSerializableApprovalCard = (input: unknown): SerializableApprovalCard =>
  SerializableApprovalCardSchema.parse(input);

export const safeParseSerializableApprovalCard = (
  input: unknown,
): SerializableApprovalCard | null => SerializableApprovalCardSchema.safeParse(input).data ?? null;

/** Kaiju: an icon component (upstream looks a lucide name up in the whole icon set). */
export type ApprovalIcon = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

export interface ApprovalCardProps extends SerializableApprovalCard {
  className?: string | undefined;
  onConfirm?: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
  /* --- Kaiju slots (KOBE-1116) ------------------------------------------------------------ */
  /** Shown instead of `icon`. */
  iconComponent?: ApprovalIcon;
  /** The title as rich content (the plain `title` still names the receipt). */
  titleContent?: ReactNode;
  /** The description as rich content (lists, warnings). */
  descriptionContent?: ReactNode;
  /** Body content after the metadata list (the exact input, admin and git details). */
  children?: ReactNode;
  /** Replaces the default Approve / Deny buttons (a split Allow button, a busy state). */
  actions?: ReactNode;
  /** Below the actions (expiry, errors). */
  footer?: ReactNode;
  /** The card element, so the caller can bring it into view and move focus to it. */
  cardRef?: Ref<HTMLElement>;
  /** Extra data attributes on the card (`data-kaiju-approval`). */
  dataAttributes?: Readonly<Record<`data-${string}`, string>>;
  /** Receipt: the line's label instead of Approved / Denied / Expired. */
  receiptLabel?: string;
  /** Receipt: small tags after the title ("remembered"). */
  receiptTags?: readonly string[];
  /** Receipt: what Show details reveals (the input and the reason). */
  receiptDetails?: ReactNode;
}
