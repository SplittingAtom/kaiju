/**
 * Asks the workspace to open the What's new dialog (KOBE-1000): the profile menu sits in the bar,
 * outside the workspace that renders the dialog, so its "What's new" item goes through this event
 * (the palette runs the `whats-new` command's binding directly).
 */
export const WHATS_NEW_EVENT = "kaiju:whats-new";

export function requestWhatsNew(): void {
  window.dispatchEvent(new CustomEvent(WHATS_NEW_EVENT));
}

/** Calls `open` for every request; returns the unsubscribe. */
export function onWhatsNewRequest(open: () => void): () => void {
  window.addEventListener(WHATS_NEW_EVENT, open);
  return () => window.removeEventListener(WHATS_NEW_EVENT, open);
}
