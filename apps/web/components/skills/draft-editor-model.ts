import type { ApiError } from "../../lib/api/client";
import type { ReplacedHeld } from "../../lib/skills/drafts-api";
import type { ManifestWritten } from "../../lib/skills/manifest-choice";

/** How long a file's edits pause before it is written, and the longest it waits while typing goes on. */
export const SAVE_IDLE_MS = 400;
export const SAVE_MAX_WAIT_MS = 1200;

/** `held`: saved, but waiting for the agent's turn to end before it applies (KOBE-961). */
export type SaveStatus = "saved" | "held" | "pending" | "saving" | "error" | "conflict";

export type ManifestOutcome =
  ({ readonly ok: true } & ManifestWritten) | { readonly ok: false; readonly error: ApiError };

/** The manifest's path (the package contract's reserved root name). */
export const MANIFEST = "kaiju.skill.yaml";

export const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** A change waits for the edits before it; when one of them failed, it doesn't go ahead. */
export const UNSAVED: ApiError = {
  status: 0,
  code: "unsaved_changes",
  message: "An earlier change isn't saved yet. Fix that first.",
};

/** A held write of `path` that replaced an earlier held edit of it (KOBE-963): tell the member. */
export interface HeldReplacement extends ReplacedHeld {
  readonly path: string;
}
