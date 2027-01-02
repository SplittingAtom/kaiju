import { windowRequest } from "../shell/window-request";

/**
 * The skill builder's tab in the canvas (KOBE-963, spec docs/specs/skill-builder.md
 * §6.3, SB-12): a tab of kind `skill`, `skill:<draftId>`, showing one Workbench draft beside the
 * chat. Like file tabs it is remembered with the thread it was opened from (SB-D1: it belongs to
 * that conversation and shows while it is on screen, KOBE-947) and never collides with an artifact
 * id or a file tab.
 *
 * A page outside the workspace's providers (a Skills page in the panel over the chat) asks for one
 * with {@link requestOpenSkill}; the canvas's provider listens.
 */
const PREFIX = "skill:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const skillTabId = (draftId: string): string => `${PREFIX}${draftId.toLowerCase()}`;

/** The draft a skill tab shows, or null for any other tab id. */
export function draftIdOfTab(id: string): string | null {
  if (!id.startsWith(PREFIX)) return null;
  const draftId = id.slice(PREFIX.length);
  return UUID.test(draftId) ? draftId.toLowerCase() : null;
}

export const isSkillTab = (id: string): boolean => draftIdOfTab(id) !== null;

export const OPEN_SKILL_EVENT = "kaiju:open-skill";

const openRequest = windowRequest<{ readonly draftId: string }, string>(
  OPEN_SKILL_EVENT,
  (detail) => {
    const id = (detail as { readonly draftId?: unknown } | null)?.draftId;
    return typeof id === "string" && UUID.test(id) ? id.toLowerCase() : null;
  },
);

/** Opens a skill draft's builder beside the conversation on screen (from anywhere in the page). */
export function requestOpenSkill(draftId: string): void {
  openRequest.request({ draftId });
}

/** Calls `open` for every valid request; returns the unsubscribe. */
export const onOpenSkillRequest = openRequest.listen;
