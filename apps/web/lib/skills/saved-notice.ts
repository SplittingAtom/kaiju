/**
 * The last "Save skill to Workbench" of this tab (KOBE-322, coordinator): the chat stays open and
 * shows a link to the draft, until the member closes it or saves another. A tiny external store
 * (immutable snapshots) so the thread menu writes it and the chat's banner reads it.
 */
export interface SavedSkill {
  readonly draftId: string;
  readonly name: string;
  /** Saving again from the same conversation updated an existing draft. */
  readonly updated: boolean;
}

let current: SavedSkill | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export function showSavedSkill(saved: SavedSkill): void {
  current = { ...saved };
  emit();
}

export function clearSavedSkill(): void {
  current = null;
  emit();
}

export const savedSkill = (): SavedSkill | null => current;

export function subscribeSavedSkill(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * What a refused "Save skill to Workbench" tells the member (KOBE-963). During an agent turn on
 * that draft the whole-folder save is refused (`agent_turn`, KOBE-961 review L2): held edits land
 * file by file on top of the turn, but a whole folder would replace the files the agent wrote.
 */
export function saveRefusedText(error: { readonly code: string; readonly message: string }): {
  readonly short: string;
  readonly full: string;
} {
  if (error.code === "agent_turn")
    return {
      short: "Not saved yet",
      full: "The agent is working on this skill draft right now. Saving the whole folder would replace what it changes in this turn, so it waits: save again when the agent's turn ends, or edit the draft beside the chat, where your edits are held and applied after the turn.",
    };
  return { short: "Not saved", full: error.message };
}
