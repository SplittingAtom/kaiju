import { STEP_UP_SCOPE_MAX } from "@kaiju/db";
import { parseOauthBundle } from "./oauth/bundle.js";
import { scopeUnion, type PreviousGrant } from "./oauth/client.js";

/** Step-up helpers shared by the team grant and the Site credential (KOBE-1014). */

/** Merges `scope` into a stored step-up list, within the column's bound. */
export function mergeStepUp(stored: string | null, scope: string): string {
  const tokens = scopeUnion(stored ?? "", scope);
  while (tokens.join(" ").length > STEP_UP_SCOPE_MAX) tokens.pop();
  return tokens.join(" ");
}

/** Opens a sealed bundle for its issuer and scope only; undefined when it does not open. */
export function previousOf(
  open: () => string,
  stepUpScope: string | null,
): PreviousGrant | undefined {
  try {
    const bundle = parseOauthBundle(open());
    return {
      issuer: bundle.issuer,
      scope: bundle.scope,
      stepUpScope: stepUpScope ?? undefined,
    };
  } catch {
    return undefined;
  }
}
