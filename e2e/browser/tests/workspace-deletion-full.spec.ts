import { expect, test, type Browser, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi, secondBrowser, workspaceFile } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-798 (DW-11, spec delete-workspace §8): the whole deletion of a Workspace on a test site,
 * from request to tombstone. Safe on a shared test site:
 *
 * - It runs only where the grace period is shortened (a test setting under an hour:
 *   `ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '2 minutes'`, migration 0266). On a
 *   site with the full grace it skips before writing anything, so it never deletes there.
 * - It deletes only Workspaces it created in this run, with a fresh slug `e2e-del-<time>`. It
 *   checks the approval rule lets KAIJU_USER approve their own request (the Site owner under "Site
 *   owner only", the only Site admin under "Two site admins") before creating anything.
 * - The other Workspace it watches (KAIJU_USER's active team) is only read.
 * - KAIJU_USER works in the throwaway Workspace from a second session of their own, and member2
 *   (KAIJU_USER2) joins it as a plain member for the banner check; both sessions get their active
 *   team back, and member2 keeps their own Workspace (the deletion removes only the throwaway
 *   membership).
 *
 * ac-5 needs a person whose only Workspace is the throwaway one and who can sign in afterwards:
 * KAIJU_LONE_USER / KAIJU_LONE_PW, a password account in no Workspace (made once by the operator:
 * Kaiju has no sign-up and the invitation link only goes by email, which the browser cannot read).
 * After the run they are again in no Workspace, so the same account serves every run. Without it
 * ac-5 is checked at the API level only (no one deactivated, member2 still in their Workspace) and
 * the test records an annotation saying so.
 *
 * No model tokens. About 5-15 minutes, mostly waiting for the deletion job (every minute):
 * `npx playwright test workspace-deletion-full`.
 */
const USER = process.env["KAIJU_USER"];
const PW = process.env["KAIJU_PW"];
const USER2 = process.env["KAIJU_USER2"];
const PW2 = process.env["KAIJU_PW2"];
const LONE_USER = process.env["KAIJU_LONE_USER"];
const LONE_PW = process.env["KAIJU_LONE_PW"];

const REASON = "Browser spec KOBE-798: deletes its own throwaway workspace end to end.";
/** At or above this grace period the spec does not run (it would never see the deletion). */
const MAX_GRACE_SECONDS = 3_600;
/** The deletion job ticks every minute; the steps (namespace included) take a few minutes. */
const DELETION_TIMEOUT_MS = 15 * 60_000;
const POLL_MS = 5_000;
const NO_TEAM_TEXT = "You are not in any team yet. Ask an admin to add you to one.";
const TEAM_KEY = "kaiju.lastTeamId";

interface SiteTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly state?: string;
}

interface SiteUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly siteRole: string;
  readonly deactivatedAt: string | null;
}

interface Summary {
  readonly members: number;
  readonly leftWithoutWorkspace: readonly { readonly id: string }[];
  readonly threads: number;
  readonly projects: number;
  readonly files: number;
}

interface Deletion {
  readonly state: string;
  readonly slug: string;
  readonly rule: string;
  readonly blockers: readonly string[];
  readonly summary: Summary | null;
  readonly grace: { readonly seconds: number };
  readonly request: object | null;
  readonly approval: { readonly selfApproved: boolean } | null;
  readonly progress: {
    readonly step: string;
    readonly halted: string | null;
    readonly lastError: { readonly message: string } | null;
  } | null;
  readonly tombstone: {
    readonly deletedAt: string | null;
    readonly summary: {
      readonly counts: { readonly threads: number; readonly projects: number } | null;
      readonly rowsTotal: number;
    } | null;
  } | null;
  readonly actions: Record<string, boolean>;
}

const deletionPath = (teamId: string, step = "") => `/v1/site/teams/${teamId}/deletion${step}`;

async function readDeletion(page: Page, teamId: string): Promise<Deletion> {
  const r = await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId));
  expect(r.status, `deletion of ${teamId}`).toBe(200);
  return r.json.deletion;
}

async function siteUsers(page: Page): Promise<SiteUser[]> {
  return (await pageApi<{ users: SiteUser[] }>(page, "GET", "/v1/site/users")).json.users;
}

async function rosterIds(page: Page, teamId: string): Promise<string[]> {
  const r = await pageApi<{ members: { userId: string }[] }>(
    page,
    "GET",
    `/v1/site/teams/${teamId}/members`,
  );
  return r.json.members.map((m) => m.userId).sort();
}

/** What ac-3 compares before and after: state, members and the Workspace's own counts. */
async function snapshotOf(page: Page, teamId: string) {
  const d = await readDeletion(page, teamId);
  return {
    state: d.state,
    members: await rosterIds(page, teamId),
    threads: d.summary?.threads,
    projects: d.summary?.projects,
  };
}

/** Makes `teamId` the session's active team (server and the page's stored header). */
async function activate(page: Page, teamId: string): Promise<void> {
  const put = await pageApi(page, "PUT", "/v1/me/teams/active", { teamId });
  expect(put.status, "switch the active team").toBe(200);
  await page.evaluate(([key, id]) => window.localStorage.setItem(key, id), [TEAM_KEY, teamId]);
}

/** Puts a session back on `teamId` without throwing (used in `finally`, not to hide the cause). */
async function restoreTeam(page: Page, teamId: string): Promise<void> {
  try {
    await activate(page, teamId);
  } catch (err) {
    test.info().annotations.push({ type: "restore-failed", description: String(err) });
  }
}

/** The approval rule lets KAIJU_USER approve their own request (checked before writing). */
function canSelfApprove(rule: string, me: SiteUser, users: readonly SiteUser[]): boolean {
  if (rule === "owner_only") return me.siteRole === "owner";
  const otherAdmin = users.some(
    (u) => u.id !== me.id && u.siteRole !== "user" && u.deactivatedAt === null,
  );
  return me.siteRole !== "user" && !otherAdmin;
}

async function addMembers(page: Page, teamId: string, userIds: string[]): Promise<void> {
  const added = await pageApi(page, "POST", `/v1/site/teams/${teamId}/members`, {
    userIds,
    role: "member",
  });
  expect(added.status, JSON.stringify(added.json)).toBeLessThan(300);
}

/** A project with a file, a titled thread in it and an upload: model-free use of the Workspace. */
async function useWorkspace(owner: Page, slug: string): Promise<string> {
  const project = await pageApi<{ id: string }>(owner, "POST", "/v1/projects", {
    name: `KOBE-798 ${slug}`,
  });
  expect(project.status, JSON.stringify(project.json)).toBe(201);
  expect(await uploadToProject(owner, project.json.id, "notes.md", "# KOBE-798\n")).toBe(201);
  const thread = await pageApi<{ thread_id: string }>(owner, "POST", "/v1/threads", {
    project_id: project.json.id,
    title: `KOBE-798 ${slug}`,
  });
  expect(thread.status, JSON.stringify(thread.json)).toBe(201);
  expect(await workspaceFile(owner, `uploads/${slug}.txt`, "KOBE-798 upload")).toBeLessThan(300);
  return project.json.id;
}

async function uploadToProject(page: Page, projectId: string, name: string, text: string) {
  return page.evaluate(
    async ({ projectId, name, text, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const form = new FormData();
      form.set("file", new File([text], name, { type: "text/markdown" }));
      const res = await fetch(`/v1/projects/${projectId}/files`, {
        method: "POST",
        headers: team ? { "x-kaiju-team": team } : {},
        body: form,
      });
      return res.status;
    },
    { projectId, name, text, teamKey: TEAM_KEY },
  );
}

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

/** member2 sees the banner, Export my data and no composer; a write is refused (ac-1). */
async function checkMemberBanner(browser: Browser, teamId: string): Promise<void> {
  const second = await secondBrowser(browser, USER2, PW2);
  const before = (await pageApi<{ activeTeamId: string | null }>(second, "GET", "/v1/me/teams"))
    .json.activeTeamId;
  try {
    await activate(second, teamId);
    await second.goto("/");
    await expect(second.getByText(/This workspace will be deleted/)).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(second.getByRole("link", { name: "Export my data" })).toBeVisible();
    await expect(second.getByText(/This workspace is read-only until it is deleted/)).toBeVisible();
    await expect(second.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
    const refused = await pageApi<{ code: string }>(second, "POST", "/v1/threads", {});
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe("workspace_pending_deletion");
  } finally {
    // member2's sessions land where they did before (their own Workspace).
    if (before && before !== teamId) await restoreTeam(second, before);
    await second.context().close();
  }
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

/**
 * Waits for `deleted` (ac-2), failing at once on a halt. Returns the states seen; `deleting` can
 * pass between two polls when the job finishes within one tick, so the audit trail is the proof
 * that it ran (checked by the caller).
 */
async function waitForDeleted(page: Page, teamId: string): Promise<Set<string>> {
  const seen = new Set<string>();
  const deadline = Date.now() + DELETION_TIMEOUT_MS;
  for (;;) {
    const d = await readDeletion(page, teamId);
    seen.add(d.state);
    expect(
      d.progress?.halted ?? null,
      `halted: ${d.progress?.lastError?.message ?? ""}`,
    ).toBeNull();
    if (d.state === "deleted") return seen;
    expect(Date.now(), `still ${d.state} (step ${d.progress?.step ?? "-"})`).toBeLessThan(deadline);
    await page.waitForTimeout(POLL_MS);
  }
}

async function auditActions(page: Page, teamId: string): Promise<string[]> {
  const r = await pageApi<{ events: { action: string }[] }>(
    page,
    "GET",
    `/v1/site/audit?teamId=${teamId}&limit=200`,
  );
  expect(r.status).toBe(200);
  return r.json.events.map((e) => e.action);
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
    const mine = await pageApi<{ teams: { registry?: boolean }[] }>(p, "GET", "/v1/me/teams");
    expect(mine.json.teams.filter((t) => !t.registry)).toHaveLength(0);
  } finally {
    await context.close();
  }
}

/**
 * ac-4: the released slug makes a new Workspace. It is deleted again at once (request and
 * approval through the API, no wait): the grace is short in this run, so the job removes it
 * within minutes, and leaving it would add one Workspace per run (its slug is unique per run, so
 * it could never serve as a reusable probe).
 */
async function reuseSlug(page: Page, slug: string, adminUserId: string): Promise<void> {
  const created = await pageApi<{ team: SiteTeam }>(page, "POST", "/v1/site/teams", {
    slug,
    name: `E2E deletion reuse ${slug}`,
    adminUserId,
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  await deleteRightAway(page, created.json.team);
}

async function deleteRightAway(page: Page, team: SiteTeam): Promise<void> {
  const asked = await pageApi(page, "POST", deletionPath(team.id), {
    reason: REASON,
    slug: team.slug,
  });
  expect(asked.status, JSON.stringify(asked.json)).toBe(201);
  const approved = await pageApi<{ deletion: Deletion }>(
    page,
    "POST",
    deletionPath(team.id, "/approve"),
    {
      slug: team.slug,
    },
  );
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  expect(approved.json.deletion.state).toBe("pending_deletion");
}

/**
 * After a failure before the approval, the throwaway Workspace is left active with no request
 * and member2 out of it (it then stays, named `e2e-del-*`, for an operator to delete). After the
 * approval nothing is undone: the deletion goes on by itself and removes the memberships.
 */
async function cleanUp(page: Page, teamId: string, guests: string[]): Promise<void> {
  // Never throws: an error here would hide the failure that brought the test here.
  try {
    await settleThrowaway(page, teamId, guests);
  } catch (err) {
    test.info().annotations.push({ type: "cleanup-failed", description: String(err) });
  }
}

async function settleThrowaway(page: Page, teamId: string, guests: string[]): Promise<void> {
  const d = (await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId))).json
    .deletion;
  if (d.state !== "active") return;
  if (d.request) {
    await pageApi(
      page,
      "POST",
      deletionPath(teamId, d.actions["withdraw"] ? "/withdraw" : "/deny"),
    );
  }
  const roster = await rosterIds(page, teamId);
  for (const id of guests.filter((g) => roster.includes(g))) {
    await pageApi(page, "DELETE", `/v1/site/teams/${teamId}/members/${id}?expectedRole=member`);
  }
  test.info().annotations.push({
    type: "leftover",
    description: `Workspace ${d.slug} stays active (failed before approval); delete it by hand.`,
  });
}

test("a workspace goes from request to deleted; others untouched; slug reusable", async ({
  page,
  browser,
}) => {
  test.setTimeout(DELETION_TIMEOUT_MS + 10 * 60_000);
  test.skip(!USER || !PW || !USER2 || !PW2, "KAIJU_USER/PW and KAIJU_USER2/PW2 are required");
  const panel = panelOf(page);
  await page.goto("/admin/site/teams");
  await expect(panel.getByRole("heading", { level: 1, name: "Teams" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });

  // The other Workspace (ac-3): KAIJU_USER's active team, only read. Its deletion view also gives
  // the site's grace period and approval rule before anything is written.
  const homeId = (await pageApi<{ activeTeamId: string | null }>(page, "GET", "/v1/me/teams")).json
    .activeTeamId;
  expect(homeId, "KAIJU_USER has an active team").toBeTruthy();
  if (!homeId) return;
  const home = await readDeletion(page, homeId);
  test.skip(
    home.grace.seconds >= MAX_GRACE_SECONDS,
    `The site's grace period is ${home.grace.seconds} s: run only with a shortened grace ` +
      "(ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '2 minutes').",
  );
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
  const homeBefore = await snapshotOf(page, homeId);
  expect(homeBefore.members, "member2 is in the other Workspace").toContain(member2.id);

  // The throwaway Workspace, KAIJU_USER its team admin.
  const slug = `e2e-del-${Date.now().toString(36)}`;
  const created = await pageApi<{ team: SiteTeam }>(page, "POST", "/v1/site/teams", {
    slug,
    name: `E2E deletion ${slug}`,
    adminUserId: me.id,
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  const team = created.json.team;
  const guests = [member2.id, ...(lone ? [lone.id] : [])];

  // Whether the lone member's only Workspace is the throwaway one (read before the request).
  const ac5 = { loneAlone: false };
  try {
    // ac-1: use it from a second session of KAIJU_USER (the main session's team stays put).
    const owner = await secondBrowser(browser, USER, PW);
    try {
      await activate(owner, team.id);
      const projectId = await useWorkspace(owner, slug);
      await addMembers(page, team.id, guests);
      const summary = (await readDeletion(page, team.id)).summary;
      expect(summary?.threads).toBeGreaterThanOrEqual(1);
      expect(summary?.projects).toBeGreaterThanOrEqual(1);
      expect(summary?.files).toBeGreaterThanOrEqual(2);
      ac5.loneAlone = !!lone && !!summary?.leftWithoutWorkspace.some((u) => u.id === lone.id);
      if (lone && !ac5.loneAlone) {
        test.info().annotations.push({
          type: "ac-5",
          description: "KAIJU_LONE_USER is in another Workspace: the sign-in check is skipped.",
        });
      }

      await requestAndApproveInConsole(page, team, ac5.loneAlone ? lone : undefined);
      const approved = await readDeletion(page, team.id);
      expect(approved.state).toBe("pending_deletion");
      expect(approved.approval?.selfApproved).toBe(home.rule === "two_admins");

      await checkMemberBanner(browser, team.id);
      await checkOwnerReadOnly(owner, projectId, slug);
    } finally {
      await restoreTeam(owner, homeId);
      await owner.context().close();
    }

    // ac-2: deleting, then deleted, verified, with the tombstone's totals and no halt.
    const seen = await waitForDeleted(page, team.id);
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
      expect(actions, `audit trail of ${slug}`).toContain(action);
    }
    expect(actions).not.toContain("governance.workspace_deletion.halted");
    test.info().annotations.push({ type: "states", description: [...seen].join(" → ") });
    expect(await rosterIds(page, team.id), "every membership is gone").toHaveLength(0);

    // ac-3: the other Workspace is as it was, and member2 is still in it.
    expect(await snapshotOf(page, homeId)).toEqual(homeBefore);

    // ac-5: nobody was deactivated; the lone member signs in to the no-team screen.
    const now = await siteUsers(page);
    for (const id of [me.id, ...guests]) {
      expect(now.find((u) => u.id === id)?.deactivatedAt, `user ${id} active`).toBeNull();
    }
    if (lone && ac5.loneAlone) await checkLoneMember(browser, page, lone);
    else if (!lone) {
      test.info().annotations.push({
        type: "ac-5",
        description:
          "Checked at the API level only (no one deactivated): set KAIJU_LONE_USER/KAIJU_LONE_PW " +
          "to a password account in no Workspace for the sign-in check.",
      });
    }

    // ac-4: the old slug makes a new Workspace (deleted again right away, see reuseSlug).
    await reuseSlug(page, slug, me.id);
  } finally {
    await cleanUp(page, team.id, guests);
  }
});
