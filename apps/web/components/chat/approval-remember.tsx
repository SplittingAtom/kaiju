"use client";

import type { RememberScope } from "@kaiju/protocol";
import type { RememberOptions } from "../../lib/chat/types";
import { visible } from "../../lib/security/visible";
import styles from "./chat.module.css";

function whenText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** How long the chosen rule holds, in words, from the server's own expiry. */
export function lifetime(scope: RememberScope, expiresAt: string | null, timeZone: string): string {
  const until = expiresAt === null ? null : whenText(expiresAt);
  if (scope === "thread") {
    return until
      ? `Ends with this conversation, at the latest ${until}.`
      : "Ends with this conversation.";
  }
  if (scope === "run")
    return until ? `Ends with this run, at the latest ${until}.` : "Ends with this run.";
  if (scope === "today") return `Ends at midnight (${timeZone}): ${until ?? ""}.`;
  if (scope === "forever")
    return until ? `Ends ${until}.` : "Until you revoke it in My area, Approvals.";
  return until ? `Ends ${until}.` : "";
}

/** Reason codes only an unattended run (scheduled or auto) gives: it never asks, it refuses. */
const UNATTENDED_CODES: ReadonlySet<string> = new Set([
  "scheduled_run_no_prompt",
  "mode_auto_not_allowlisted",
]);

/**
 * Whether the card asks because another run of the member's, a scheduled or auto one, would refuse
 * the call (KOBE-800): the conversation's own decision never asks with these codes. Such a run
 * reads team rules only, so remembering here does not stop the next card while it runs.
 */
export function askedForUnattendedRun(reasons: readonly { readonly code: string }[]): boolean {
  return reasons.some((r) => UNATTENDED_CODES.has(r.code));
}

/**
 * What "Only this exact action" would save (KOBE-289), shown on the card while it is on, before
 * the member picks a remember choice from the Allow menu: the server's exact pattern verbatim.
 */
export function ExactPattern({ exact }: { readonly exact: NonNullable<RememberOptions["exact"]> }) {
  return (
    <div className={styles.hint}>
      {!exact.pinsAll && <p>The other arguments, such as the content, may differ.</p>}
      <ul aria-label="Exact action to remember">
        {Object.entries(exact.argPattern).map(([pointer, glob]) => (
          <li key={pointer}>
            <code>{visible(pointer)}</code> is exactly <code>{visible(unescapeGlob(glob))}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The literal text a server-derived exact glob matches (it escapes only `*`, `?` and `\`). */
export function unescapeGlob(glob: string): string {
  return glob.replace(/\\([\\*?])/g, "$1");
}
