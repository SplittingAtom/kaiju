import { z } from "zod";
import { uuidSchema } from "./common.js";

/**
 * Smart Starter chips (KOBE-895, spec docs/specs/smart-starters.md SS-C). CONTRACT: the chips the
 * current member sees on the new-conversation screen, beside the agent's own starters.
 *
 * - Served only while the Site allows Smart Starters and the Workspace turned them on; otherwise,
 *   and when there is nothing to suggest, `chips` is empty.
 * - At most {@link SMART_STARTER_CHIPS_MAX}: a Workspace admin's pinned starters first, then
 *   popular requests and popular resources in turn.
 * - Resource chips (`project`, `project_file`, `connector`) are filtered per request to what the
 *   viewer can open right now (SS3); a chip for anything else is never sent.
 * - A chip fills the composer with `prompt`; it never sends by itself.
 *
 * Route (server): `GET /v1/team/smart-starters/chips` → {@link SmartStarterChips}.
 */

/** At most this many Smart Starter chips per member (SSD4). */
export const SMART_STARTER_CHIPS_MAX = 4;
/** Longest chip text and composer text, in characters (as the `smart_starters` table). */
export const SMART_STARTER_CHIP_LABEL_MAX = 80;
export const SMART_STARTER_CHIP_PROMPT_MAX = 500;

/** `request`: a popular request (or an admin's own starter); the rest are popular resources. */
export const SMART_STARTER_CHIP_KINDS = [
  "request",
  "project",
  "project_file",
  "connector",
] as const;
export const smartStarterChipKindSchema = z.enum(SMART_STARTER_CHIP_KINDS);
export type SmartStarterChipKind = z.infer<typeof smartStarterChipKindSchema>;

export const smartStarterChipSchema = z.strictObject({
  /** The starter's or resource row's id (stable across requests until the next refresh). */
  id: uuidSchema,
  kind: smartStarterChipKindSchema,
  /** The chip's text. */
  label: z.string().min(1).max(SMART_STARTER_CHIP_LABEL_MAX),
  /** What the chip puts in the composer. */
  prompt: z.string().min(1).max(SMART_STARTER_CHIP_PROMPT_MAX),
});
export type SmartStarterChip = z.infer<typeof smartStarterChipSchema>;

export const smartStarterChipsSchema = z.strictObject({
  chips: z.array(smartStarterChipSchema).max(SMART_STARTER_CHIPS_MAX),
});
export type SmartStarterChips = z.infer<typeof smartStarterChipsSchema>;
