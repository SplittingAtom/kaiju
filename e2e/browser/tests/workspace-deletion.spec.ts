import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi, secondBrowser } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-791 (DW-4, spec delete-workspace §5.3-§5.4, §5.15): request, approval, the members' banner
 * and cancel of a Workspace deletion in Site console › Teams. Safe on a shared test site: it
 * never touches an existing Workspace. It uses its own throwaway Workspace (slug
 * `e2e-deletion-probe`, created on the first run with member2 as its first team admin, kept and
 * reused afterwards: a Workspace can only go away by being deleted), and always ends with that
 * Workspace active again (cancel, or withdraw when it did not get as far as the approval), so
 * nothing is ever deleted.
 *
 * KAIJU_USER must be a Site admin (the gate1 Owner) and KAIJU_USER2 / KAIJU_PW2 a member who signs
 * in with a password. The approval step needs the approval rule to let KAIJU_USER approve their
 * own request: the Site owner under "Site owner only", or the only Site admin under "Two site
 * admins" (a self-approval). Otherwise the spec stops after the request (skipped) and withdraws
 * it. The approval emails every Site admin and the probe's members. Spends no model tokens:
 * `npx playwright test workspace-deletion`.
 */
const USER2 = process.env["KAIJU_USER2"];
const PW2 = process.env["KAIJU_PW2"];
const SLUG = "e2e-deletion-probe";
const NAME = "E2E deletion probe";
const REASON = "Browser spec KOBE-791: checks the deletion flow, then cancels it.";

interface SiteTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly state?: string;
  readonly deletionRequested?: boolean;
}

interface Deletion {
  readonly state: string;
  readonly request: { readonly requestedBy: { readonly id: string } | null } | null;
  readonly actions: Record<string, boolean>;
}

const deletionPath = (teamId: string, step = "") => `/v1/site/teams/${teamId}/deletion${step}`;

async function probeTeam(page: Page): Promise<SiteTeam | undefined> {
  const list = await pageApi<{ teams: SiteTeam[] }>(page, "GET", "/v1/site/teams");
  return list.json.teams.find((t) => t.slug === SLUG);
}

/** Brings the probe back to active with no request, whatever an earlier run left behind. */
async function settle(page: Page, teamId: string): Promise<void> {
  const d = (await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId))).json
    .deletion;
  if (d.state === "pending_deletion") {
    await pageApi(page, "POST", deletionPath(teamId, "/cancel"), { reason: REASON });
  } else if (d.state === "active" && d.request) {
    await pageApi(
      page,
      "POST",
      deletionPath(teamId, d.actions["withdraw"] ? "/withdraw" : "/deny"),
    );
  }
  const after = (await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId))).json
    .deletion;
  expect(after.state, "the probe workspace is active again").toBe("active");
  expect(after.request).toBeNull();
}

test("request, approval, the members' banner and cancel of a workspace deletion", async ({
  page,
  browser,
}) => {
  test.skip(!USER2 || !PW2, "KAIJU_USER2 and KAIJU_PW2 are required");
  const panel = panelOf(page);
  await page.goto("/admin/site/teams");
  await expect(panel.getByRole("heading", { level: 1, name: "Teams" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });

  // The throwaway Workspace: created once, reused afterwards; never an existing one.
  let team = await probeTeam(page);
  if (!team) {
    const users = await pageApi<{ users: { id: string; email: string }[] }>(
      page,
      "GET",
      "/v1/site/users",
    );
    const member2 = users.json.users.find((u) => u.email === USER2?.toLowerCase());
    expect(member2, "member2 is a Kaiju user").toBeTruthy();
    const created = await pageApi<{ team: SiteTeam }>(page, "POST", "/v1/site/teams", {
      slug: SLUG,
      name: NAME,
      adminUserId: member2?.id,
    });
    expect(created.status).toBe(201);
    team = created.json.team;
  }
  expect(team.slug).toBe(SLUG);
  const teamId = team.id;
  const teamName = team.name;
  await settle(page, teamId);
  await page.reload();

  try {
    // Request: the dialog's summary, a reason and the slug; no deactivation option.
    await panel
      .getByRole("button", { name: `Delete workspace… ${teamName}` })
      .click({ timeout: SHELL_TIMEOUT_MS });
    const ask = page.getByRole("dialog", { name: `Delete ${teamName}?` });
    await expect(ask.getByText(/What is deleted/)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(ask.getByText(/People left with no workspace/)).toBeVisible();
    await expect(ask.getByText("kaiju backup")).toBeVisible();
    await expect(ask.getByText(/read-only for/)).toBeVisible();
    await expect(ask.getByRole("checkbox")).toHaveCount(0);
    await ask.getByLabel(/Reason/).fill(REASON);
    await ask.getByLabel(/slug to confirm/).fill(SLUG);
    await ask.getByRole("button", { name: "Ask to delete" }).click();
    await expect(ask).toBeHidden({ timeout: SHELL_TIMEOUT_MS });

    const deletionPanel = panel.getByRole("region", { name: `Deletion of ${teamName}` });
    await expect(deletionPanel.getByText(/Deletion requested/)).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const approveButton = deletionPanel.getByRole("button", { name: "Approve deletion…" });
    const mayApprove = await approveButton.isVisible();
    test.skip(
      !mayApprove,
      "The approval rule needs another site admin to approve: stopping after the request (withdrawn).",
    );

    // Approval: the same summary, the slug again; the Workspace turns read-only.
    await approveButton.click();
    const approve = page.getByRole("dialog", { name: `Approve the deletion of ${teamName}?` });
    await expect(approve.getByText(/What is deleted/)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await approve.getByLabel(/slug to confirm/).fill(SLUG);
    await approve.getByRole("button", { name: "Approve deletion" }).click();
    await expect(panel.getByText(new RegExp(`${teamName} is now read-only`))).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const row = panel.getByRole("row").filter({ hasText: SLUG }).first();
    await expect(row).toContainText("Pending deletion until");

    // The banner: member2 (the probe's team admin) sees it in the chat, with Export my data and
    // no composer, and in the Team console with no actions.
    const second = await secondBrowser(browser, USER2, PW2);
    const before = await second.evaluate(async () => {
      const res = await fetch("/v1/me/teams");
      return ((await res.json()) as { activeTeamId: string | null }).activeTeamId;
    });
    try {
      const put = await pageApi(second, "PUT", "/v1/me/teams/active", { teamId });
      expect(put.status).toBe(200);
      await second.evaluate((id) => window.localStorage.setItem("kaiju.lastTeamId", id), teamId);
      await second.goto("/");
      const banner = second.getByText(/This workspace will be deleted/);
      await expect(banner).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      await expect(second.getByRole("link", { name: "Export my data" })).toBeVisible();
      await expect(
        second.getByText(/This workspace is read-only until it is deleted/),
      ).toBeVisible();
      await expect(second.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
      // A write is refused with the read-only code, not a crash.
      const refused = await pageApi<{ code: string }>(second, "POST", "/v1/threads", {});
      expect(refused.status).toBe(409);
      expect(refused.json.code).toBe("workspace_pending_deletion");

      await second.goto("/admin/team/members");
      const consoleBanner = panelOf(second).getByText("This workspace is scheduled for deletion");
      await expect(consoleBanner).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      await expect(panelOf(second).getByRole("button", { name: /cancel deletion/i })).toHaveCount(
        0,
      );
    } finally {
      // member2's next sign-in lands where it did before.
      if (before && before !== teamId) {
        await pageApi(second, "PUT", "/v1/me/teams/active", { teamId: before });
        await second.evaluate((id) => window.localStorage.setItem("kaiju.lastTeamId", id), before);
      }
      await second.context().close();
    }

    // Cancel: a reason; the Workspace is active again.
    await deletionPanel.getByRole("button", { name: "Cancel deletion…" }).click();
    const cancel = page.getByRole("dialog", { name: `Cancel the deletion of ${teamName}?` });
    await cancel.getByLabel(/Reason/).fill(REASON);
    await cancel.getByRole("button", { name: "Cancel deletion" }).click();
    await expect(
      panel.getByText(new RegExp(`The deletion of ${teamName} was cancelled`)),
    ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(row).toContainText("Active");
  } finally {
    // Whatever happened above, the probe ends active with no request: nothing is deleted.
    await settle(page, teamId);
  }
});
