import { expect, test } from "./support/chat.js";
import { RUN_TIMEOUT_MS } from "./support/constants.js";
import { styleViolations, watchStyleViolations } from "./support/csp.js";
import { toolTurn } from "./support/gate5.js";

/**
 * KOBE-868 ac-1: a mermaid artifact renders (an svg data URL in an `<img>`) without one CSP
 * violation. Mermaid used to put its stylesheet into a scratch SVG in the live page and parse it
 * again in DOMPurify, and the nonce CSP refused both (two reports a diagram). One short model turn
 * (create_artifact never asks).
 */
test("mermaid artifact: renders as an image and logs no CSP violation", async ({ chat, page }) => {
  const title = `kobe-868-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await chat.open();
  await watchStyleViolations(page);
  await page.evaluate(() => {
    const w = window as unknown as { kaijuCspViolations: string[] };
    w.kaijuCspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.kaijuCspViolations.push(`${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  await chat.send(
    toolTurn("create_artifact", {
      kind: "mermaid",
      title,
      content: "graph TD\n  A[Start] --> B{Choice}\n  B -->|yes| C[Done]\n  B -->|no| A",
    }),
  );
  await chat.threadId(); // create_artifact never asks (PROMPT_EXEMPT_KAIJU_TOOLS)
  await chat.waitForIdle();

  const diagram = page.getByRole("img", { name: `Diagram: ${title}` });
  await expect(diagram).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  await expect(diagram).toHaveAttribute("src", /^data:image\/svg\+xml/);
  expect(await diagram.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  // Reports are queued as tasks: give them a moment to arrive before reading.
  await page.waitForTimeout(500);
  expect(await styleViolations(page)).toEqual([]);
  expect(
    await page.evaluate(
      () => (window as unknown as { kaijuCspViolations: string[] }).kaijuCspViolations,
    ),
  ).toEqual([]);
});
