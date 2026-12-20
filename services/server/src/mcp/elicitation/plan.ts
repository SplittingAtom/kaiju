import type { ElicitationField, ElicitationReason } from "@kaiju/protocol";
import { parseElicitation } from "./form.js";
import { checkElicitationUrl } from "./url.js";

/** The card a connector's request becomes, when someone is asked. */
export type ElicitationCard =
  | {
      readonly mode: "form";
      readonly message: string;
      readonly fields: readonly ElicitationField[];
    }
  | {
      readonly mode: "url";
      readonly message: string;
      readonly url: string;
      readonly url_domain: string;
    };

/** What happens to a request: answered at once (by Kaiju or a rule), or asked on a card. */
export type ElicitationPlan =
  | {
      readonly kind: "answer";
      readonly action: "accept" | "decline";
      readonly by: "kaiju" | "rule";
      readonly reason: ElicitationReason;
      /** What the request was, for the audit and the notification (`confirm`: no fields). */
      readonly mode: "form" | "confirm" | "url";
    }
  | { readonly kind: "ask"; readonly card: ElicitationCard; readonly waitMs: number };

export interface PlanInput {
  /** The connector's `elicitation/create` request, as mcp-proxy relayed it (untrusted). */
  readonly request: unknown;
  readonly connector: { readonly url: string; readonly linkOrigins: readonly string[] };
  /** From the call's ticket: nobody watches the run (EL-1), and the rule that allowed it (EL-1b). */
  readonly unattended: boolean;
  readonly allowRule: "user" | "team" | undefined;
  /** The Site setting (EL-4). */
  readonly timeoutMs: number;
  /** The call's own time left for the member (mcp-proxy's interactive budget). */
  readonly maxWaitMs: number;
}

/** Shortest wait worth showing a card for. */
export const MIN_WAIT_MS = 1_000;

const modeOf = (card: ElicitationCard): "form" | "confirm" | "url" =>
  card.mode === "url" ? "url" : card.fields.length === 0 ? "confirm" : "form";

/**
 * Decides a connector's request (KOBE-986). In order: a request Kaiju cannot show, a form asking
 * for a secret (EL-3) or a page outside the connector's domain and the admin's allowlist (EL-5) is
 * declined by Kaiju; in an unattended run (EL-1) a confirm-only request the member's remembered
 * approval or a team allow rule already covers is accepted by that rule (EL-1b) and anything else
 * declined; otherwise the member is asked, for the Site's timeout or the call's shorter time left
 * (EL-4).
 */
export function planElicitation(input: PlanInput): ElicitationPlan {
  const parsed = parseElicitation(input.request);
  if (!parsed.ok) {
    return { kind: "answer", action: "decline", by: "kaiju", reason: parsed.reason, mode: "form" };
  }
  let card: ElicitationCard;
  if (parsed.mode === "url") {
    const checked = checkElicitationUrl(
      parsed.url,
      input.connector.url,
      input.connector.linkOrigins,
    );
    if (!checked.ok) {
      return {
        kind: "answer",
        action: "decline",
        by: "kaiju",
        reason: "url_not_allowed",
        mode: "url",
      };
    }
    card = { mode: "url", message: parsed.message, url: checked.url, url_domain: checked.domain };
  } else {
    card = { mode: "form", message: parsed.message, fields: parsed.fields };
  }
  const mode = modeOf(card);
  if (input.unattended) {
    if (mode === "confirm" && input.allowRule !== undefined) {
      return {
        kind: "answer",
        action: "accept",
        by: "rule",
        reason: input.allowRule === "user" ? "remembered_approval" : "allow_rule",
        mode,
      };
    }
    return { kind: "answer", action: "decline", by: "kaiju", reason: "unattended", mode };
  }
  const waitMs = Math.min(input.timeoutMs, input.maxWaitMs);
  if (waitMs < MIN_WAIT_MS) {
    return { kind: "answer", action: "decline", by: "kaiju", reason: "not_shown", mode };
  }
  return { kind: "ask", card, waitMs };
}
