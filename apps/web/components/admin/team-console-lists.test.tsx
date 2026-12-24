// @vitest-environment jsdom
// jsdom, not happy-dom (KOBE-1063): with a Radix dialog open, happy-dom's axe run reports
// aria-hidden-focus on Radix's focus guards (aria-hidden spans with tabindex 0) that jsdom does not.
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { must } from "../../lib/testing/must";
import { TeamBudgetsPage } from "./team/budgets-page";
import { TeamInvitesPage } from "./team/invites-page";
import { MembersPage } from "./team/members-page";
import { TeamSmartStartersPage } from "./team/smart-starters-page";
import { ME, forbidNativeConfirm, renderTeam, stubApi } from "./testing";

/**
 * KOBE-998 (LP-B): the Team console's list-first screens have no axe violations (WCAG 2.1 A and
 * AA), with the list showing and with its create panel open; the + shows its tooltip on keyboard
 * focus.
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

const MEMBERS = {
  members: [
    { userId: ME.id, name: ME.name, email: ME.email, role: "team_admin", joinedAt: "2026-10-01" },
    { userId: "u-bob", name: "Bob", email: "b@x.io", role: "member", joinedAt: "2026-10-01" },
  ],
};
const none = { monthly_usd: null, daily_usd: null, monthly_tokens: null, daily_tokens: null };
const spend = { month_usd: 1, day_usd: 0, month_tokens: 0, day_tokens: 0 };
const BUDGETS = {
  period: { month: "2026-10-01", day: "2026-10-04" },
  site: {
    user_requests_per_minute: 60,
    percent_used: { month_usd: null, day_usd: null, month_tokens: null, day_tokens: null },
  },
  team: { ...none, user_requests_per_minute: null, spent: spend, member_default: none },
  effective_requests_per_minute: 60,
  members: [{ ...none, user_id: "u-bob", name: "Bob", email: "b@x.io", spent: spend }],
};
const STARTERS = {
  settings: { enabled: true, site_allowed: true, active: true },
  last_refresh: null,
  starters: [
    {
      id: "a-1",
      origin: "admin",
      label: "Plan the sprint",
      prompt: "Plan the sprint",
      member_count: null,
      pinned: true,
      hidden: false,
      generated_at: null,
      created_at: "2026-12-01T10:00:00.000Z",
    },
  ],
  resources: [],
};

const SCREENS: readonly {
  readonly name: string;
  readonly page: () => ReactElement;
  readonly routes: Record<string, readonly [number, unknown?]>;
  readonly heading: string;
  readonly add: string;
}[] = [
  {
    name: "Invitations",
    page: () => <TeamInvitesPage />,
    routes: { "GET /v1/team/invites": [200, { invitations: [] }] },
    heading: "Open invitations (0)",
    add: "Invite to the team",
  },
  {
    name: "Members and roles",
    page: () => <MembersPage />,
    routes: {
      "GET /v1/team/members": [200, MEMBERS],
      "GET /v1/team/memory/stewards": [200, { level: "team", stewards: [] }],
    },
    heading: "Members (2)",
    add: "Invite to the team",
  },
  {
    name: "Budgets",
    page: () => <TeamBudgetsPage />,
    routes: {
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
    },
    heading: "Member budgets (1)",
    add: "Set a member budget",
  },
  {
    name: "Smart Starters",
    page: () => <TeamSmartStartersPage />,
    routes: {
      "GET /v1/team/smart-starters/preview": [200, STARTERS],
      "GET /v1/team/context-starters": [200, { enabled: true, site_allowed: true }],
    },
    heading: "Your pinned starters (1)",
    add: "Pin a starter",
  },
];

describe("Team console list-first screens (KOBE-998)", () => {
  for (const s of SCREENS) {
    it(`${s.name}: no axe violations with the list and with the create panel open`, async () => {
      stubApi(s.routes);
      renderTeam(s.page(), {
        permissions: ["team.members.manage", "team.budgets.manage", "team.smart_starters.manage"],
      });
      expect(await screen.findByRole("heading", { name: s.heading })).toBeTruthy();
      await noAxeViolations();
      const add = must(screen.getAllByRole("button", { name: s.add })[0]);
      add.focus();
      expect((await screen.findByRole("tooltip")).textContent).toMatch(s.add);
      await userEvent.click(add);
      expect(await screen.findByRole("dialog", { name: s.add })).toBeTruthy();
      await noAxeViolations();
      await userEvent.keyboard("{Escape}");
      expect(document.activeElement).toBe(add);
    });
  }
});
