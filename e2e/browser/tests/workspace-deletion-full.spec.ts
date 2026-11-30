import { expect, test, type Browser, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import {
  REASON,
  activate,
  addMembers,
  auditActions,
  canSelfApprove,
  cleanUp,
  createTeam,
  deleteRightAway,
  myTeams,
  readDeletion,
  restoreTeam,
  rosterIds,
  sessionTeam,
  siteTeams,
  siteUsers,
  uploadToProject,
  useWorkspace,
  waitForDeleted,
  type SiteTeam,
  type SiteUser,
} from "./support/deletion.js";
import { pageApi, secondBrowser, workspaceFile } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-798 (DW-11, spec delete-workspace §8): the whole deletion of a Workspace on a test site,
 * from request to tombstone. Safe on a shared test site:
 *
 * - It runs only with a grace period of 2 to 5 minutes (a test setting:
 *   `ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '3 minutes'`, migration 0266). With
 *   the full grace (or any grace over 5 minutes, which the wait could not cover) it skips before
 *   writing anything, so it never deletes there; under 2 minutes the grace could end while the
 *   read-only state is being checked, so it skips too.
 * - It deletes only Workspaces it created in this run (`e2e-del-<time>`, its neighbour
 *   `e2e-del-<time>a`, and the reused slug). It checks the approval rule lets KAIJU_USER approve
 *   their own request (the Site owner under "Site owner only", the only Site admin under "Two
 *   site admins") before creating anything.
 * - ac-3 watches the neighbour Workspace (slug sorting right after the deleted one, spec §8 item
 *   2), which the spec owns, so nothing else writes there; KAIJU_USER's own Workspace is only read
 *   (member2 must still be in it).
 * - KAIJU_USER works in the throwaway Workspaces from a second session of their own; member2
 *   (KAIJU_USER2) joins them as a plain member for the banner check. Both sessions get their
 *   active team back; the deletions remove only the throwaway memberships.
 *
 * ac-5 is exercised only with KAIJU_LONE_USER / KAIJU_LONE_PW: a password account in no Workspace
 * (made once by the operator: Kaiju has no sign-up and the invitation link only goes by email,
 * which the browser cannot read). It joins the deleted Workspace only, and is again in no
 * Workspace after the run, so the same account serves every run. Without it (or when it turns out
 * to be in another Workspace) the test still passes but records an `ac-5-not-covered` annotation:
 * no one was left without a Workspace.
 *
 * KAIJU_RETENTION_PAUSED on the server also pauses the deletion job: the wait then times out.
 * No model tokens. About 10-20 minutes, mostly waiting for the deletion job (every minute):
 * `npx playwright test workspace-deletion-full`.
 */
const USER = process.env["KAIJU_USER"];
const PW = process.env["KAIJU_PW"];
const USER2 = process.env["KAIJU_USER2"];
const PW2 = process.env["KAIJU_PW2"];
const LONE_USER = process.env["KAIJU_LONE_USER"];
const LONE_PW = process.env["KAIJU_LONE_PW"];

/** Below this the grace could end while the read-only state is checked after the approval. */
const MIN_GRACE_SECONDS = 120;
/** Above this the wait (grace + steps) gets too long for one run; the full grace is 30 days. */
const MAX_GRACE_SECONDS = 300;
/** The job's steps after the grace (it ticks every minute; the namespace takes a while). */
const STEPS_MS = 12 * 60_000;
/** Everything but the two waits: sign-ins, set-up, console dialogs, checks. */
const SETUP_MS = 10 * 60_000;
const NO_TEAM_TEXT = "You are not in any team yet. Ask an admin to add you to one.";

/** Request and approval in Site console › Teams, as a Site admin does it (ac-1). */
async function requestAndApproveInConsole(page: Page, team: SiteTeam, lone?: SiteUser) {
  const panel = panelOf(page);
  await page.goto("/admin/site/teams");
  await panel
    .getByRole("button", { name: `Delete workspace… ${team.name}` })
    .click({ timeout: SHELL_TIMEOUT_MS });
  const ask = page.getByRole("dialog", { name: `Delete ${team.name}?` });
  await expect(ask.getByText(/People left with no workspace/)).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  if (lone) await expect(ask.getByText(lone.name).first()).toBeVisible();
  await expect(ask.getByRole("checkbox"), "no deactivation option (Q5)").toHaveCount(0);
  await ask.getByLabel(/Reason/).fill(REASON);
  await ask.getByLabel(/slug to confirm/).fill(team.slug);
  await ask.getByRole("button", { name: "Ask to delete" }).click();
  await expect(ask).toBeHidden({ timeout: SHELL_TIMEOUT_MS });

  const deletionPanel = panel.getByRole("region", { name: `Deletion of ${team.name}` });
  const approveButton = deletionPanel.getByRole("button", { name: "Approve deletion…" });
  await expect(approveButton).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await approveButton.click();
  const approve = page.getByRole("dialog", { name: `Approve the deletion of ${team.name}?` });
  await approve.getByLabel(/slug to confirm/).fill(team.slug);
  await approve.getByRole("button", { name: "Approve deletion" }).click();
  await expect(panel.getByText(new RegExp(`${team.name} is now read-only`))).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
}

/** member2 (signed in before the approval) sees the banner and no composer; writes refused. */
async function checkMemberBanner(member: Page, teamId: string): Promise<void> {
  await activate(member, teamId);
  await member.goto("/");
  await expect(member.getByText(/This workspace will be deleted/)).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(member.getByRole("link", { name: "Export my data" })).toBeVisible();
  await expect(member.getByText(/This workspace is read-only until it is deleted/)).toBeVisible();
  await expect(member.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
  const refused = await pageApi<{ code: string }>(member, "POST", "/v1/threads", {});
  expect(refused.status).toBe(409);
  expect(refused.json.code).toBe("workspace_pending_deletion");
}

/** The owner's second session: reads still work, uploads are refused (ac-1 read-only state). */
async function checkOwnerReadOnly(owner: Page, projectId: string, slug: string): Promise<void> {
  await owner.goto("/");
  await expect(owner.getByText(/This workspace will be deleted/)).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  const read = await pageApi(owner, "GET", `/v1/projects/${projectId}`);
  expect(read.status, "reads stay open during the grace period").toBe(200);
  expect(await uploadToProject(owner, projectId, "late.md", "refused")).toBe(409);
  expect(await workspaceFile(owner, `uploads/${slug}-late.txt`, "refused")).toBe(409);
}

/** What ac-3 compares before and after for the neighbour Workspace. */
async function snapshotOf(page: Page, teamId: string) {
  const d = await readDeletion(page, teamId);
  const listed = (await siteTeams(page)).find((t) => t.id === teamId);
  return {
    state: d.state,
    listed: { slug: listed?.slug, state: listed?.state },
    members: await rosterIds(page, teamId),
    threads: d.summary?.threads,
    projects: d.summary?.projects,
    files: d.summary?.files,
  };
}

/** ac-2: deleted, verified (the verify step's audit row), the tombstone's totals, no halt. */
async function checkDeleted(page: Page, team: SiteTeam, seen: Set<string>): Promise<void> {
  const done = await readDeletion(page, team.id);
  expect(done.state).toBe("deleted");
  expect(done.slug, "the slug is released").toMatch(/^deleted-[0-9a-f]{20}$/);
  expect(done.tombstone?.deletedAt).toBeTruthy();
  expect(done.tombstone?.summary?.counts?.threads).toBeGreaterThanOrEqual(1);
  expect(done.tombstone?.summary?.counts?.projects).toBeGreaterThanOrEqual(1);
  expect(done.tombstone?.summary?.rowsTotal).toBeGreaterThan(0);
  const actions = await auditActions(page, team.id);
  for (const action of [
    "governance.workspace_deletion.requested",
    "governance.workspace_deletion.approved",
    "governance.workspace_deletion.started",
    "governance.workspace_deletion.step_completed",
    "governance.workspace.deleted",
  ]) {
    expect(actions, `audit trail of ${team.slug}`).toContain(action);
  }
  expect(actions).not.toContain("governance.workspace_deletion.halted");
  test.info().annotations.push({ type: "states", description: [...seen].join(" → ") });
  expect(await rosterIds(page, team.id), "every membership is gone").toHaveLength(0);
}

/** ac-5: the lone member is active, signs in and sees the no-team screen. */
async function checkLoneMember(browser: Browser, page: Page, lone: SiteUser): Promise<void> {
  const after = (await siteUsers(page)).find((u) => u.id === lone.id);
  expect(after?.deactivatedAt, "the lone member stays active (Q5)").toBeNull();
  const context = await browser.newContext({ storageState: undefined });
  try {
    const p = await context.newPage();
    await p.goto("/sign-in");
    await p.getByLabel("Email").fill(LONE_USER ?? "");
    await p.getByLabel("Password").fill(LONE_PW ?? "");
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await p.waitForURL((url) => !url.pathname.startsWith("/sign-in"), {
      timeout: SHELL_TIMEOUT_MS,
    });
    await p.goto("/");
    await expect(p.getByText(NO_TEAM_TEXT).first()).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const mine = await myTeams(p);
    expect(mine.teams.filter((t) => !t.registry)).toHaveLength(0);
  } finally {
    await context.close();
  }
}

function ac5NotCovered(why: string): void {
  test.info().annotations.push({
    type: "ac-5-not-covered",
    description: `No one was left without a workspace; ac-5 not verified (${why}).`,
  });
}

test("a workspace goes from request to deleted; its neighbour untouched; slug reusable", async ({
  page,
  browser,
}) => {
  test.skip(!USER || !PW || !USER2 || !PW2, "KAIJU_USER/PW and KAIJU_USER2/PW2 are required");
  const panel = panelOf(page);
  await page.goto("/admin/site/teams");
  await expect(panel.getByRole("heading", { level: 1, name: "Teams" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });

  // KAIJU_USER's own Workspace, only read: its deletion view gives the grace and the rule before
  // anything is written, and member2 must still be in it at the end.
  const homeId = await sessionTeam(page);
  expect(homeId, "KAIJU_USER has a team").toBeTruthy();
  if (!homeId) return;
  const home = await readDeletion(page, homeId);
  const grace = home.grace.seconds;
  test.skip(
    grace > MAX_GRACE_SECONDS || grace < MIN_GRACE_SECONDS,
    `The site's grace period is ${grace} s: run only with 2-5 minutes ` +
      "(ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '3 minutes').",
  );
  const waitMs = grace * 1000 + STEPS_MS;
  test.setTimeout(SETUP_MS + 2 * waitMs);
  const users = await siteUsers(page);
  const myId = (await pageApi<{ user: { id: string } }>(page, "GET", "/v1/me")).json.user.id;
  const me = users.find((u) => u.id === myId);
  const member2 = users.find((u) => u.email === USER2?.toLowerCase());
  const lone = LONE_USER ? users.find((u) => u.email === LONE_USER.toLowerCase()) : undefined;
  expect(me, "KAIJU_USER is in the site's users").toBeTruthy();
  expect(member2, "member2 is a Kaiju user").toBeTruthy();
  if (!me || !member2) return;
  test.skip(
    !canSelfApprove(home.rule, me, users),
    "The approval rule needs another site admin to approve: not starting.",
  );
  if (LONE_USER) expect(lone, "KAIJU_LONE_USER is a Kaiju user").toBeTruthy();
  expect(await rosterIds(page, homeId), "member2 is in KAIJU_USER's Workspace").toContain(
    member2.id,
  );

  // The Workspace to delete and its neighbour (slug sorting right after it), KAIJU_USER admin of
  // both; every Workspace made here is cleaned up in `finally`.
  const slug = `e2e-del-${Date.now().toString(36)}`;
  const made: { team: SiteTeam; guests: string[] }[] = [];
  const make = async (s: string, name: string, guests: string[]) => {
    const t = await createTeam(page, s, name, me.id);
    made.push({ team: t, guests });
    return t;
  };
  const guests = [member2.id, ...(lone ? [lone.id] : [])];
  const team = await make(slug, `E2E deletion ${slug}`, guests);
  const ac5 = { loneAlone: false };

  try {
    const neighbour = await make(`${slug}a`, `E2E deletion neighbour ${slug}a`, [member2.id]);
    const owner = await secondBrowser(browser, USER, PW);
    const member = await secondBrowser(browser, USER2, PW2);
    const memberBefore = await sessionTeam(member);
    const throwaways = [team.id, neighbour.id];
    try {
      // ac-1: use both from KAIJU_USER's second session (the main session's team stays put).
      await activate(owner, neighbour.id);
      await useWorkspace(owner, neighbour.slug);
      await addMembers(page, neighbour.id, [member2.id]);
      await activate(owner, team.id);
      const projectId = await useWorkspace(owner, slug);
      await addMembers(page, team.id, guests);
      const summary = (await readDeletion(page, team.id)).summary;
      expect(summary?.threads).toBeGreaterThanOrEqual(1);
      expect(summary?.projects).toBeGreaterThanOrEqual(1);
      expect(summary?.files).toBeGreaterThanOrEqual(2);
      ac5.loneAlone = !!lone && !!summary?.leftWithoutWorkspace.some((u) => u.id === lone.id);
      const neighbourBefore = await snapshotOf(page, neighbour.id);

      // Request and approve; from here the grace runs, so only quick checks follow.
      await requestAndApproveInConsole(page, team, ac5.loneAlone ? lone : undefined);
      const approved = await readDeletion(page, team.id);
      expect(approved.state).toBe("pending_deletion");
      expect(approved.approval?.selfApproved).toBe(home.rule === "two_admins");
      await checkMemberBanner(member, team.id);
      await checkOwnerReadOnly(owner, projectId, slug);
      expect((await readDeletion(page, team.id)).state, "the grace ended mid-check").toBe(
        "pending_deletion",
      );

      // ac-2: deleting, then deleted.
      await checkDeleted(page, team, await waitForDeleted(page, team.id, waitMs));

      // ac-3: the neighbour is as it was; member2 is still in KAIJU_USER's Workspace.
      expect(await snapshotOf(page, neighbour.id)).toEqual(neighbourBefore);
      expect(await rosterIds(page, homeId)).toContain(member2.id);
    } finally {
      await restoreTeam(member, memberBefore, throwaways);
      await restoreTeam(owner, homeId, throwaways);
      await member.context().close();
      await owner.context().close();
    }

    // ac-5: nobody was deactivated; the lone member signs in to the no-team screen.
    const now = await siteUsers(page);
    for (const id of [me.id, ...guests]) {
      expect(now.find((u) => u.id === id)?.deactivatedAt, `user ${id} active`).toBeNull();
    }
    if (!lone) ac5NotCovered("KAIJU_LONE_USER is not set");
    else if (!ac5.loneAlone) ac5NotCovered("KAIJU_LONE_USER is in another Workspace");
    else await checkLoneMember(browser, page, lone);

    // ac-4: the old slug makes a new Workspace. It and the neighbour are deleted too (grace is
    // short in this run; leaving them would add Workspaces every run, and their slugs are unique,
    // so they could never be reusable probes), and followed to `deleted` so a halt is seen.
    const reused = await make(slug, `E2E deletion reuse ${slug}`, []);
    await deleteRightAway(page, reused);
    await deleteRightAway(page, neighbour);
    await Promise.all([reused, neighbour].map((t) => waitForDeleted(page, t.id, waitMs)));
  } finally {
    for (const m of made) await cleanUp(page, m.team.id, m.guests);
  }
});
