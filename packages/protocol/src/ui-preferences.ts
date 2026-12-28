import { z } from "zod";

/**
 * Layout preferences per user (KOBE-202, CE8): they follow the member across devices.
 *
 * - `GET /v1/me/preferences` -> {@link uiPreferencesResponseSchema}: what the caller has stored
 *   (absent key = the default).
 * - `PUT /v1/me/preferences` with {@link uiPreferencesSchema}: stores the keys sent, keeps the
 *   others; `artifact_width: null` goes back to the default (half the space right of the rail).
 *   Unknown keys are refused (400), as are values out of bounds; the threads share is clamped.
 *
 * `detail_expanded` (KOBE-208, CE12): the Detail toggle, all reasoning and tool cards open.
 * `rail_width` (KOBE-305): the expanded rail's dragged width; `null` goes back to the default.
 * `rail_panels` (KOBE-419): which of the rail's panels show, Threads, Files or both (the default);
 * never none, so the rail always has something to show. Since KOBE-453 the threads are a panel:
 * "both" or "files" shows the rail's Files | Apps section, "threads" hides it.
 * `rail_tab` (KOBE-448): the tab that section shows, Files (the default) or Apps.
 * `workbench_editor_width` (KOBE-459): the Workbench editor rail's dragged width; `null` goes back
 * to the default (the rail takes the width the file tree leaves).
 * `rail_picker` (KOBE-460): the picker app (its app id) the Apps tab renders live, or `null` for
 * None. Absent (never chosen) shows the first live picker (KOBE-461); a remembered picker that is
 * not live for the member shows the first live one, with a note.
 * `auto_open_edits` (KOBE-489): the proposed-edit card's "Open edits automatically" switch; a live
 * proposal opens its file with the inline diff. Absent is off.
 * `editor_line_wrap` (KOBE-806): the code editor's line-wrap toggle; absent is on.
 * `threads_file_rail_width` (KOBE-614): the Threads panel's workspace rail's dragged width; `null`
 * goes back to the default (the rail takes what the thread column leaves).
 * `collapsed_columns` (KOBE-913): which of the artifact column and the conversation column the
 * member collapsed to a slim strip, per window band where they are columns side by side (`wide`,
 * 1100 px and up; `medium`, 820 to 1100 px). Absent is expanded; the client keeps at most one of
 * the two collapsed and sends the whole value on each change. With two conversation panes
 * (KOBE-918) `conversation` means both panes collapsed, and `pane` (`primary` or `secondary`) the
 * one pane collapsed while the other stays open.
 * `split_panes` (KOBE-917): split conversations, per window band where two panes sit split
 * (`wide`, `medium`): the arrangement the member chose where both are possible (`stacked` or
 * `side_by_side`; absent follows the window's width) and the first pane's share of each
 * arrangement's divider (`stacked`, `side`: one-word keys, since the web client camel-cases
 * replies), clamped to {@link SPLIT_SHARE_BOUNDS}; absent is half. The client sends the whole
 * value on each change.
 * `last_seen_release_member` and `last_seen_release_admin` (KOBE-1000, WN-2): the newest member
 * and admin release notes the member has seen in the What's new dialog (note ids,
 * `<YYYY-MM-DD>-<slug>`, `@kaiju/guide/whats-new`), each stored only from notes of that audience
 * actually shown; absent until then. Since KOBE-1010 (WN-4) each is a mark: every note of that
 * audience at or before it counts as seen (the old newest-seen values migrate as they are).
 * `seen_release_notes` (KOBE-1010): the ids of the notes after the marks the member has seen, at
 * most {@link SEEN_RELEASE_NOTES_MAX} (room left under the column's 4096-byte bound); the client keeps it short (only notes still in its bundle,
 * old runs folded into the marks) and sends the whole list on each change.
 * `console_trend_days` (KOBE-978, SP-2): the range of the console homes' sparklines, 7 or 30
 * days; absent is 7.
 *
 * `GET` also answers `account_created_at` (KOBE-1000): when the caller's account was made, so the
 * dialog shows a brand-new account nothing until the next build. Read-only; never stored here.
 */

/** A release note's id (KOBE-1000): the merge date, then a lowercase slug. */
export const RELEASE_NOTE_ID_PATTERN = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,79}$/;

/** The most ids `seen_release_notes` holds (KOBE-1010); `@kaiju/guide`'s SEEN_NOTES_MAX. */
export const SEEN_RELEASE_NOTES_MAX = 24;

/** Threads' share of the rail's height over Files (CE5): never squeezing either section out. */
export const THREADS_SHARE_BOUNDS = { min: 0.2, max: 0.8 } as const;

/**
 * The artifact column's width in px (CE7): never under 360 px; the upper bound only keeps the
 * stored value sane (whether it fits is decided on the screen it is applied to).
 */
export const ARTIFACT_WIDTH_BOUNDS = { min: 360, max: 8192 } as const;

/**
 * The expanded rail's dragged width in px (KOBE-305): from 200 (names still readable) to 560;
 * whether it fits beside the conversation is decided on the screen it is applied to.
 */
export const RAIL_WIDTH_BOUNDS = { min: 200, max: 560 } as const;

/**
 * The Workbench editor rail's dragged width in px (KOBE-459): never under 320 (the frontmatter
 * form stays usable); the upper bound only keeps the stored value sane (whether it fits beside the
 * file tree is decided on the screen it is applied to).
 */
export const WORKBENCH_EDITOR_WIDTH_BOUNDS = { min: 320, max: 8192 } as const;

/**
 * The Threads panel's workspace rail's dragged width in px (KOBE-614): never under 240 (file names
 * stay readable); the upper bound only keeps the stored value sane (whether it fits beside the
 * folders and the threads is decided on the screen it is applied to).
 */
export const THREADS_FILE_RAIL_WIDTH_BOUNDS = { min: 240, max: 8192 } as const;

/** The console homes' sparkline ranges in days (KOBE-978). */
export const CONSOLE_TREND_DAYS = [7, 30] as const;
export type ConsoleTrendDays = (typeof CONSOLE_TREND_DAYS)[number];

/** The rail's panels on screen (KOBE-419): one of them, or both. */
export const RAIL_PANELS = ["both", "threads", "files"] as const;
export type RailPanels = (typeof RAIL_PANELS)[number];

/** The rail section's tabs (KOBE-448): the member's last one is kept. */
export const RAIL_TABS = ["files", "apps"] as const;
export type RailTab = (typeof RAIL_TABS)[number];

/** The window bands where the artifact column and the conversation sit side by side (KOBE-913). */
export const COLUMN_BANDS = ["wide", "medium"] as const;
export type ColumnBand = (typeof COLUMN_BANDS)[number];

/** The two conversation panes of a split (split conversations, KOBE-916..918). */
export const SPLIT_PANE_IDS = ["primary", "secondary"] as const;
export type SplitPaneId = (typeof SPLIT_PANE_IDS)[number];

const collapsedColumnsOfBand = z.strictObject({
  artifact: z.boolean().optional(),
  conversation: z.boolean().optional(),
  /** KOBE-918: the one split pane collapsed to its strip while the other is open. */
  pane: z.enum(SPLIT_PANE_IDS).optional(),
});

/** KOBE-913: the collapsed columns, per band. */
export const collapsedColumnsSchema = z.strictObject({
  wide: collapsedColumnsOfBand.optional(),
  medium: collapsedColumnsOfBand.optional(),
});
export type CollapsedColumns = z.infer<typeof collapsedColumnsSchema>;

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Two conversation panes side by side or one above the other (split conversations, KOBE-917). */
export const SPLIT_ARRANGEMENTS = ["stacked", "side_by_side"] as const;
export type SplitArrangement = (typeof SPLIT_ARRANGEMENTS)[number];

/** The first pane's share of the split (KOBE-917): neither pane is squeezed out. */
export const SPLIT_SHARE_BOUNDS = { min: 0.2, max: 0.8 } as const;

const splitShare = z
  .number()
  .finite()
  .min(0)
  .max(1)
  .transform((n) => round3(Math.min(SPLIT_SHARE_BOUNDS.max, Math.max(SPLIT_SHARE_BOUNDS.min, n))));

const splitPanesOfBand = z.strictObject({
  arrangement: z.enum(SPLIT_ARRANGEMENTS).optional(),
  stacked: splitShare.optional(),
  side: splitShare.optional(),
});

/** KOBE-917: the split's arrangement and divider positions, per band. */
export const splitPanesSchema = z.strictObject({
  wide: splitPanesOfBand.optional(),
  medium: splitPanesOfBand.optional(),
});
export type SplitPanes = z.infer<typeof splitPanesSchema>;

/** An MCP App's id (KOBE-436): the SHA-256 of `connectorId:uri`, lowercase hex. */
const APP_ID_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Largest PUT body the server reads (bytes): the column's own bound (`UI_PREFERENCES_MAX_BYTES`),
 * since KOBE-1010 a full `seen_release_notes` list fits.
 */
export const UI_PREFERENCES_MAX_BODY = 4096;

/*
 * `roster_emails` (KOBE-1146, Chris 2026-12-27): the member's "Email me about agent roster
 * proposals and decisions" in My settings; absent is on. Off stops those emails only: the bell
 * notices stay. Site-wide, like the rest of the document (the notices may sit in any Workspace).
 */

/** A share in [0, 1], clamped to {@link THREADS_SHARE_BOUNDS}. */
export const threadsShareSchema = z
  .number()
  .finite()
  .min(0)
  .max(1)
  .transform((n) =>
    round3(Math.min(THREADS_SHARE_BOUNDS.max, Math.max(THREADS_SHARE_BOUNDS.min, n))),
  );

export const uiPreferencesSchema = z.strictObject({
  rail_collapsed: z.boolean().optional(),
  threads_share: threadsShareSchema.optional(),
  artifact_width: z
    .number()
    .int()
    .min(ARTIFACT_WIDTH_BOUNDS.min)
    .max(ARTIFACT_WIDTH_BOUNDS.max)
    .nullable()
    .optional(),
  detail_expanded: z.boolean().optional(),
  rail_width: z
    .number()
    .int()
    .min(RAIL_WIDTH_BOUNDS.min)
    .max(RAIL_WIDTH_BOUNDS.max)
    .nullable()
    .optional(),
  rail_panels: z.enum(RAIL_PANELS).optional(),
  rail_tab: z.enum(RAIL_TABS).optional(),
  workbench_editor_width: z
    .number()
    .int()
    .min(WORKBENCH_EDITOR_WIDTH_BOUNDS.min)
    .max(WORKBENCH_EDITOR_WIDTH_BOUNDS.max)
    .nullable()
    .optional(),
  rail_picker: z.string().regex(APP_ID_PATTERN).nullable().optional(),
  auto_open_edits: z.boolean().optional(),
  editor_line_wrap: z.boolean().optional(),
  threads_file_rail_width: z
    .number()
    .int()
    .min(THREADS_FILE_RAIL_WIDTH_BOUNDS.min)
    .max(THREADS_FILE_RAIL_WIDTH_BOUNDS.max)
    .nullable()
    .optional(),
  collapsed_columns: collapsedColumnsSchema.optional(),
  split_panes: splitPanesSchema.optional(),
  last_seen_release_member: z.string().regex(RELEASE_NOTE_ID_PATTERN).optional(),
  last_seen_release_admin: z.string().regex(RELEASE_NOTE_ID_PATTERN).optional(),
  console_trend_days: z.union(CONSOLE_TREND_DAYS.map((d) => z.literal(d))).optional(),
  roster_emails: z.boolean().optional(),
  seen_release_notes: z
    .array(z.string().regex(RELEASE_NOTE_ID_PATTERN))
    .max(SEEN_RELEASE_NOTES_MAX)
    .refine((ids) => new Set(ids).size === ids.length, "duplicate note ids")
    .optional(),
});
export type UiPreferences = z.infer<typeof uiPreferencesSchema>;

export const uiPreferencesResponseSchema = z.strictObject({
  preferences: uiPreferencesSchema,
  account_created_at: z.iso.datetime({ offset: true }).optional(),
});
export type UiPreferencesResponse = z.infer<typeof uiPreferencesResponseSchema>;

/**
 * The shape a stored document is read with: like {@link uiPreferencesSchema}, but a share outside
 * the rail's bounds is dropped rather than clamped (it no longer fits, so the default applies).
 */
const storedShape = {
  ...uiPreferencesSchema.shape,
  threads_share: z.number().min(THREADS_SHARE_BOUNDS.min).max(THREADS_SHARE_BOUNDS.max).optional(),
};

/**
 * Reads a stored or received document leniently: each known key that is valid on its own is kept,
 * anything else (unknown keys, values from an older shape) is dropped. Never throws.
 */
export function readUiPreferences(raw: unknown): UiPreferences {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(storedShape) as (keyof typeof storedShape)[];
  return Object.fromEntries(
    keys.flatMap((key) => {
      if (!Object.hasOwn(record, key) || record[key] === undefined) return [];
      const parsed = storedShape[key].safeParse(record[key]);
      return parsed.success ? [[key, parsed.data]] : [];
    }),
  ) as UiPreferences;
}
