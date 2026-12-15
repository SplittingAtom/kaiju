import { RELEASE_NOTES as GENERATED } from "./generated/release-notes.js";
import type { ReleaseNote } from "./release-notes.js";

/**
 * `@kaiju/guide/whats-new` (KOBE-1000): the release notes built into the package
 * (`docs/release-notes`, src/generated/release-notes.ts) and the selection helpers the web's
 * What's new dialog uses. A separate entry so the client bundle carries the notes, not the guide.
 */
export const RELEASE_NOTES: readonly ReleaseNote[] = GENERATED;

export {
  groupByArea,
  latestNotes,
  newestNoteId,
  notesSince,
  noteVisibleTo,
  RELEASE_NOTE_AUDIENCES,
  RELEASE_NOTE_ICONS,
  RELEASE_NOTE_ID,
  SEEN_NOTES_COMPACT_DAYS,
  SEEN_NOTES_MAX,
  seenAfter,
  type ReleaseNote,
  type ReleaseNoteAudience,
  type ReleaseNoteGroup,
  type ReleaseNoteIcon,
  type SeenChange,
  type SeenState,
  type WhatsNewState,
} from "./release-notes.js";
