import axe from "axe-core";
import { expect } from "vitest";

/**
 * Fails on WCAG 2.1 A/AA violations in `container` (colour contrast left out: jsdom and
 * happy-dom don't compute styles). Used by the list-first page tests (KOBE-997, KOBE-999).
 */
export async function expectNoAxeViolations(container: Element): Promise<void> {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}
