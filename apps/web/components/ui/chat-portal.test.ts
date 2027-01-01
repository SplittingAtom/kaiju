// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { consolePortalContainer, ensureConsolePortal } from "./chat-portal";

it("the portal root on <body> sets the app's font, and is made once (KOBE-1198)", () => {
  const root = ensureConsolePortal();
  expect(root?.parentElement).toBe(document.body);
  expect(root?.classList.contains("font-sans")).toBe(true);
  expect(ensureConsolePortal()).toBe(root);
  expect(consolePortalContainer()).toBe(root);
});
