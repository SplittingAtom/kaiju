import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi, secondBrowser } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-791 (DW-4, spec delete-workspace §5.3-§5.4, §5.15): request, approval, the members' banner
 * and cancel of a Workspace deletion in Site console › Teams. Safe on a shared test site:
 *
 * - It never touches an existing Workspace. It uses its own throwaway Workspace (slug
 *   `e2e-deletion-probe`), created on the first run with KAIJU_USER as its only team admin and
 *   reused afterwards (a Workspace can only go away by being deleted).
 * - member2 (KAIJU_USER2) is added to it as a plain member for the banner check only and removed
 *   again at the end, with their active team put back, so member2 keeps their one Workspace.
 * - It approves only under the full grace period: when the site's grace is shortened (a test
 *   setting, under a day), the deletion could start during the run, so the spec skips the approval
 *   and withdraws the request instead.
 * - `finally` always brings the probe back to active with no request (cancel, withdraw or deny),
 *   so nothing is ever deleted.
 *
 * KAIJU_USER must be a Site admin (the gate1 Owner) and KAIJU_USER2 / KAIJU_PW2 a member who signs
 * in with a password. The approval needs the rule to let KAIJU_USER approve their own request: the
 * Site owner under "Site owner only", or the only Site admin under "Two site admins" (a
 * self-approval); otherwise the spec skips after the request and withdraws it. The approval emails
 * every Site admin and the probe's members. No model tokens: `npx playwright test workspace-deletion`.
 */
const USER2 = process.env["KAIJU_USER2"];
const PW2 = process.env["KAIJU_PW2"];
const SLUG = "e2e-deletion-probe";
const NAME = "E2E deletion probe";
const REASON = "Browser spec KOBE-791: checks the deletion flow, then cancels it.";
/** Below this grace period the spec never approves (the deletion job could start mid-run). */
const MIN_GRACE_SECONDS = 86_400;

interface SiteTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

interface Deletion {
  readonly state: string;
  readonly request: { readonly requestedBy: { readonly id: string } | null } | null;
  readonly grace?: { readonly seconds: number };
  readonly actions: Record<string, boolean>;
}

const deletionPath = (teamId: string, step = "") => `/v1/site/teams/${teamId}/deletion${step}`;

async function readDeletion(page: Page, teamId: string): Promise<Deletion> {
  return (await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId))).json.deletion;
}

/** Brings the probe back to active with no request, whatever an earlier step left behind. */
async function settle(page: Page, teamId: string): Promise<void> {
  const d = await readDeletion(page, teamId);
  if (d.state === "pending_deletion") {
    await pageApi(page, "POST", deletionPath(teamId, "/cancel"), { reason: REASON });
  } else if (d.state === "active" && d.request) {
    await pageApi(
      page,
      "POST",
      deletionPath(teamId, d.actions["withdraw"] ? "/withdraw" : "/deny"),
    );
  }
  const after = await readDeletion(page, teamId);
  expect(after.state, "the probe workspace is active again").toBe("active");
  expect(after.request).toBeNull();
}

async function rosterIds(page: Page, teamId: string): Promise<string[]> {
  const r = await pageApi<{ members: { userId: string }[] }>(
    page,
    "GET",
    `/v1/site/teams/${teamId}/members`,
  );
  return r.json.members.map((m) => m.userId);
}

/** member2 is a plain member of the probe only while the spec runs (members change only while active). */
async function removeMember2(page: Page, teamId: string, member2Id: string): Promise<void> {
  if (!(await rosterIds(page, teamId)).includes(member2Id)) return;
  const res = await pageApi(
    page,
    "DELETE",
    `/v1/site/teams/${teamId}/members/${member2Id}?expectedRole=member`,
  );
  expect(res.status, "member2 removed from the probe").toBeLessThan(300);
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
  const me = (await pageApi<{ user: { id: string } }>(page, "GET", "/v1/me")).json.user;
  const users = await pageApi<{ users: { id: string; email: string }[] }>(
    page,
    "GET",
    "/v1/site/users",
  );
  const member2 = users.json.users.find((u) => u.email === USER2?.toLowerCase());
  expect(member2, "member2 is a Kaiju user").toBeTruthy();
  if (!member2) return;

  // The throwaway Workspace: created once (KAIJU_USER its only team admin), reused afterwards.
  const list = await pageApi<{ teams: SiteTeam[] }>(page, "GET", "/v1/site/teams");
  let team = list.json.teams.find((t) => t.slug === SLUG);
  if (!team) {
    const created = await pageApi<{ team: SiteTeam }>(page, "POST", "/v1/site/teams", {
      slug: SLUG,
      name: NAME,
      adminUserId: me.id,
    });
    expect(created.status).toBe(201);
    team = created.json.team;
  }
  const teamId = team.id;
  const teamName = team.name;
  await settle(page, teamId);

  try {
    // member2 joins as a plain member for the banner check (removed in `finally`).
    if (!(await rosterIds(page, teamId)).includes(member2.id)) {
      const added = await pageApi(page, "POST", `/v1/site/teams/${teamId}/members`, {
        userIds: [member2.id],
        role: "member",
      });
      expect(added.status).toBeLessThan(300);
    }
    await page.reload();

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

    // Approve only under a full grace period, and only when the rule lets KAIJU_USER approve.
    const requested = await readDeletion(page, teamId);
    const grace = requested.grace?.seconds ?? 0;
    test.skip(
      grace < MIN_GRACE_SECONDS,
      `The site's grace period is shortened (${grace} s): not approving, the request is withdrawn.`,
    );
    const approveButton = deletionPanel.getByRole("button", { name: "Approve deletion…" });
    test.skip(
      !(await approveButton.isVisible()),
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

    // The banner: member2 sees it in the chat, with Export my data and no composer.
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
      await expect(second.getByText(/This workspace will be deleted/)).toBeVisible({
        timeout: SHELL_TIMEOUT_MS,
      });
      await expect(second.getByRole("link", { name: "Export my data" })).toBeVisible();
      await expect(
        second.getByText(/This workspace is read-only until it is deleted/),
      ).toBeVisible();
      await expect(second.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
      // A write is refused with the read-only code, not a crash.
      const refused = await pageApi<{ code: string }>(second, "POST", "/v1/threads", {});
      expect(refused.status).toBe(409);
      expect(refused.json.code).toBe("workspace_pending_deletion");
    } finally {
      // member2's sessions land where they did before: their earlier team, else their other one.
      const mine = await pageApi<{ teams: { id: string; slug: string; registry?: boolean }[] }>(
        second,
        "GET",
        "/v1/me/teams",
      );
      const back =
        before && before !== teamId
          ? before
          : mine.json.teams.find((t) => t.id !== teamId && !t.registry)?.id;
      if (back) {
        await pageApi(second, "PUT", "/v1/me/teams/active", { teamId: back });
        await second.evaluate((id) => window.localStorage.setItem("kaiju.lastTeamId", id), back);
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
    // Whatever happened above: the probe ends active with no request (nothing is deleted), and
    // member2 is out of it again (member changes need an active Workspace, so settle first).
    // If settling fails the removal is still tried (review R1), so member2 is not left behind.
    try {
      await settle(page, teamId);
    } finally {
      await removeMember2(page, teamId, member2.id);
    }
  }
});
