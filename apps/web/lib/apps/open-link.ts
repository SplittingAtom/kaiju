/**
 * An MCP App's `ui/open-link` in the browser (KOBE-656, decided by Chris 2026-12-06). The frame
 * keeps its sandbox (`allow-scripts` only, no `allow-popups`): Kaiju's page opens the tab, and
 * only after a user gesture in that frame. The server decides whether the URL's origin is on the
 * connector's link allowlist (open at once) or the member must confirm it first, and audits each
 * open (host only).
 */

/** The longest URL an app may ask to open. */
export const LINK_URL_MAX = 2048;
/**
 * After an open, a Cancel or a blocked tab, the same frame cannot ask again for this long, even
 * when the browser kept (or the dialog gave the page) user activation: at most one tab per
 * gesture, and no re-asking loop. Kaiju's dialog also never hands focus back to the frame, so a
 * new request needs a new click in it.
 */
export const OPEN_LINK_COOLDOWN_MS = 1000;
/** `window.open`'s features for every app link: the new tab gets no opener and no referrer. */
export const OPEN_LINK_FEATURES = "noopener,noreferrer";

/** An absolute https URL without userinfo, at most {@link LINK_URL_MAX} characters. */
export function isOpenableLink(value: string): boolean {
  if (value.length === 0 || value.length > LINK_URL_MAX) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" && url.username === "" && url.password === "" && url.hostname !== ""
  );
}

/**
 * Whether the page holds transient user activation now (User Activation v2), i.e. a popup
 * blocker would let `window.open` through. False where the browser cannot say.
 */
export function pageHasUserActivation(): boolean {
  if (typeof navigator === "undefined") return false;
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
    .userActivation;
  return activation?.isActive === true;
}

/**
 * Whether the member just acted in this frame: the page holds transient user activation (User
 * Activation v2 passes a click or key press in a child frame up to its ancestors, for about 5 s,
 * and opening a window spends it) and the focused element is this frame (a click or key press in
 * another frame or in Kaiju's own page moves focus off it).
 */
export function frameHasUserGesture(frame: HTMLIFrameElement | null): boolean {
  if (frame === null) return false;
  return pageHasUserActivation() && frame.ownerDocument.activeElement === frame;
}
