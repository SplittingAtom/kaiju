// @vitest-environment jsdom
// jsdom, not happy-dom (KOBE-1063): with a Radix dialog open, happy-dom's axe run reports
// aria-hidden-focus on Radix's focus guards (aria-hidden spans with tabindex 0) that jsdom does not.
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { must } from "../../lib/testing/must";
import { GIT_BASE, adminConnection, list } from "./git-test-data";
import { TeamGitPage } from "./team/git/git-page";
import { forbidNativeConfirm, renderTeam, stubApi } from "./testing";

/**
 * KOBE-998 (LP-B): the Git page's list, its connect side panel and a connection's settings panel
 * have no axe violations (WCAG 2.1 A and AA); the + shows its tooltip on keyboard focus.
 */
beforeEach(forbidNativeConfirm);
afterEach(cleanup);

async function noAxeViolations() {
  const result = await axe.run(document.body, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    // No layout in jsdom: contrast is checked by the theme tests and the browser spec.
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe("Git page list and panels (KOBE-998)", () => {
  it("has no axe violations with the list, the connect panel and the settings panel", async () => {
    stubApi({
      [`GET ${GIT_BASE}`]: [200, list([adminConnection()])],
      ["GET /v1/agents?scope=team&include_archived=true"]: [200, { agents: [] }],
    });
    renderTeam(<TeamGitPage />, { permissions: ["team.git.manage"] });
    expect(await screen.findByRole("heading", { name: "Connections (1)" })).toBeTruthy();
    await noAxeViolations();
    const add = must(screen.getAllByRole("button", { name: "Connect a git organization" })[0]);
    add.focus();
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/Connect a git organization/);
    await userEvent.click(add);
    expect(await screen.findByRole("dialog", { name: "Connect a git organization" })).toBeTruthy();
    await noAxeViolations();
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(add);
    const settings = screen.getByRole("button", { name: "Settings for acme on GitHub" });
    await userEvent.click(settings);
    expect(await screen.findByRole("dialog", { name: "Settings for acme on GitHub" })).toBeTruthy();
    await noAxeViolations();
  });
});
