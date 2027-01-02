/**
 * A request from a page over the chat, or the bar, to the workspace under it, as a window event.
 * On a page loaded by its address the page is there before the workspace and its listeners, so a
 * request nobody has heard waits for the first one that listens (KOBE-1037, KOBE-1214).
 */

/** How long a request waits for the workspace to listen. */
const PENDING_MS = 60_000;

export interface WindowRequest<Detail, Request> {
  request(detail: Detail): void;
  /** Calls `handle` for every valid request, at once for a waiting one; returns the unsubscribe. */
  listen(handle: (request: Request) => void): () => void;
}

/** `parse`: the request as the workspace may act on it, or null when it is not valid. */
export function windowRequest<Detail, Request>(
  event: string,
  parse: (detail: unknown) => Request | null,
): WindowRequest<Detail, Request> {
  let pending: { readonly detail: unknown; readonly at: number } | null = null;
  return {
    request(detail) {
      pending = { detail, at: Date.now() };
      window.dispatchEvent(new CustomEvent(event, { detail }));
    },
    listen(handle) {
      const take = (detail: unknown) => {
        pending = null;
        const request = parse(detail);
        if (request !== null) handle(request);
      };
      const on = (e: Event) => take((e as CustomEvent<unknown>).detail);
      window.addEventListener(event, on);
      if (pending !== null && Date.now() - pending.at <= PENDING_MS) take(pending.detail);
      pending = null;
      return () => window.removeEventListener(event, on);
    },
  };
}
