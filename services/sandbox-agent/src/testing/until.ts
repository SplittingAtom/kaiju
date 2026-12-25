import { waitFor } from "@kaiju/protocol/testing";

/** Poll until `check` holds (never a fixed sleep before a positive assertion). KOBE-1104: a thin
 * wrapper over `waitFor` from `@kaiju/protocol/testing`; new tests call `waitFor` directly. */
export async function until(
  check: () => boolean | Promise<boolean>,
  ms = 5000,
  description = "the condition",
): Promise<void> {
  await waitFor(check, { timeout: ms, interval: 10, description });
}
