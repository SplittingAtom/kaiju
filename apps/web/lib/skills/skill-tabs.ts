/**
 * The skill builder's tab in the artifact column (KOBE-963, spec docs/specs/skill-builder.md
 * §6.3, SB-12): a tab of kind `skill`, `skill:<draftId>`, showing one Workbench draft beside the
 * chat. Like file tabs it is remembered with the thread it was opened from (SB-D1: it belongs to
 * that conversation and shows while it is on screen, KOBE-947) and never collides with an artifact
 * id or a file tab.
 *
 * A page outside the workspace's providers (a Skills page in the panel over the chat) asks for one
 * with {@link requestOpenSkill}; the artifact column's provider listens.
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

export interface OpenSkillRequest {
  readonly draftId: string;
}

/** Opens a draft's builder beside the conversation on screen (from anywhere in the page). */
export function requestOpenSkill(draftId: string): void {
  window.dispatchEvent(
    new CustomEvent<OpenSkillRequest>(OPEN_SKILL_EVENT, { detail: { draftId } }),
  );
}

/** Calls `open` for every valid request; returns the unsubscribe. */
export function onOpenSkillRequest(open: (draftId: string) => void): () => void {
  const on = (e: Event) => {
    const draftId = (e as CustomEvent<Partial<OpenSkillRequest> | null>).detail?.draftId;
    if (typeof draftId === "string" && UUID.test(draftId)) open(draftId.toLowerCase());
  };
  window.addEventListener(OPEN_SKILL_EVENT, on);
  return () => window.removeEventListener(OPEN_SKILL_EVENT, on);
}
