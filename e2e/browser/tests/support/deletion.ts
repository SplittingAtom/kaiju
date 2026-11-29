import { expect, test, type Page } from "@playwright/test";
import { pageApi, workspaceFile } from "./gate5.js";

/**
 * Site API helpers for the full workspace deletion spec (KOBE-798, spec delete-workspace §8):
 * Workspaces, members, the deletion view and its job, the audit trail and clean-up. Every call
 * runs from a signed-in page (`pageApi`: session cookie, the page's stored team header).
 */

export const REASON = "Browser spec KOBE-798: deletes its own throwaway workspace end to end.";
const TEAM_KEY = "kaiju.lastTeamId";
const POLL_MS = 5_000;
/** Polls in a row that may fail (a server rollout's 502) before the wait gives up. */
const MAX_FAILED_POLLS = 2;

export interface SiteTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly state?: string;
}

export interface SiteUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly siteRole: string;
  readonly deactivatedAt: string | null;
}

export interface Deletion {
  readonly state: string;
  readonly slug: string;
  readonly rule: string;
  readonly summary: {
    readonly leftWithoutWorkspace: readonly { readonly id: string }[];
    readonly threads: number;
    readonly projects: number;
    readonly files: number;
  } | null;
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

export const deletionPath = (teamId: string, step = "") =>
  `/v1/site/teams/${teamId}/deletion${step}`;

export async function readDeletion(page: Page, teamId: string): Promise<Deletion> {
  const r = await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId));
  expect(r.status, `deletion view of ${teamId}`).toBe(200);
  return r.json.deletion;
}

export async function siteUsers(page: Page): Promise<SiteUser[]> {
  const r = await pageApi<{ users: SiteUser[] }>(page, "GET", "/v1/site/users");
  expect(r.status, "site users").toBe(200);
  return r.json.users;
}

export async function siteTeams(page: Page): Promise<SiteTeam[]> {
  const r = await pageApi<{ teams: SiteTeam[] }>(page, "GET", "/v1/site/teams");
  expect(r.status, "site teams").toBe(200);
  return r.json.teams;
}

export async function rosterIds(page: Page, teamId: string): Promise<string[]> {
  const r = await pageApi<{ members: { userId: string }[] }>(
    page,
    "GET",
    `/v1/site/teams/${teamId}/members`,
  );
  expect(r.status, `members of ${teamId}`).toBe(200);
  return r.json.members.map((m) => m.userId).sort();
}

interface MyTeams {
  readonly activeTeamId: string | null;
  readonly teams: readonly { readonly id: string; readonly registry?: boolean }[];
}

export async function myTeams(page: Page): Promise<MyTeams> {
  const r = await pageApi<MyTeams>(page, "GET", "/v1/me/teams");
  expect(r.status, "my teams").toBe(200);
  return r.json;
}

/**
 * The session's team: the active one, else the one the page stored, else the first non-Registry
 * team (a fresh session may have no active team yet), never one of `exclude`.
 */
export async function sessionTeam(page: Page, exclude: readonly string[] = []) {
  const mine = await myTeams(page);
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), TEAM_KEY);
  const ok = (id: string | null | undefined): id is string =>
    !!id && !exclude.includes(id) && mine.teams.some((t) => t.id === id);
  if (ok(mine.activeTeamId)) return mine.activeTeamId;
  if (ok(stored)) return stored;
  return mine.teams.find((t) => !t.registry && ok(t.id))?.id ?? null;
}

/** Makes `teamId` the session's active team (server and the page's stored header). */
export async function activate(page: Page, teamId: string): Promise<void> {
  const put = await pageApi(page, "PUT", "/v1/me/teams/active", { teamId });
  expect(put.status, `switch the active team (${JSON.stringify(put.json)})`).toBe(200);
  await page.evaluate(([key, id]) => window.localStorage.setItem(key, id), [TEAM_KEY, teamId]);
}

/**
 * Puts a session back on `teamId` (or, without one, its first other team) without throwing: used
 * in `finally`, where an error would hide the cause.
 */
export async function restoreTeam(
  page: Page,
  teamId: string | null,
  exclude: readonly string[],
): Promise<void> {
  try {
    const back = teamId && !exclude.includes(teamId) ? teamId : await sessionTeam(page, exclude);
    if (back) await activate(page, back);
  } catch (err) {
    test.info().annotations.push({ type: "restore-failed", description: String(err) });
  }
}

/** The approval rule lets `me` approve their own request (the guard's rule, checked first). */
export function canSelfApprove(rule: string, me: SiteUser, users: readonly SiteUser[]): boolean {
  if (rule === "owner_only") return me.siteRole === "owner";
  const otherAdmin = users.some(
    (u) => u.id !== me.id && u.siteRole !== "user" && u.deactivatedAt === null,
  );
  return me.siteRole !== "user" && !otherAdmin;
}

export async function createTeam(
  page: Page,
  slug: string,
  name: string,
  adminUserId: string,
): Promise<SiteTeam> {
  const created = await pageApi<{ team: SiteTeam }>(page, "POST", "/v1/site/teams", {
    slug,
    name,
    adminUserId,
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return created.json.team;
}

export async function addMembers(page: Page, teamId: string, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  const added = await pageApi(page, "POST", `/v1/site/teams/${teamId}/members`, {
    userIds,
    role: "member",
  });
  expect(added.status, JSON.stringify(added.json)).toBeLessThan(300);
}

export async function uploadToProject(page: Page, projectId: string, name: string, text: string) {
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

/**
 * Model-free use of the session's active Workspace: a project with a file, a titled thread in it
 * and a workspace upload. Returns the project id.
 */
export async function useWorkspace(page: Page, slug: string): Promise<string> {
  const project = await pageApi<{ id: string }>(page, "POST", "/v1/projects", {
    name: `KOBE-798 ${slug}`,
  });
  expect(project.status, JSON.stringify(project.json)).toBe(201);
  expect(await uploadToProject(page, project.json.id, "notes.md", "# KOBE-798\n")).toBe(201);
  const thread = await pageApi<{ thread_id: string }>(page, "POST", "/v1/threads", {
    project_id: project.json.id,
    title: `KOBE-798 ${slug}`,
  });
  expect(thread.status, JSON.stringify(thread.json)).toBe(201);
  expect(await workspaceFile(page, `uploads/${slug}.txt`, "KOBE-798 upload")).toBeLessThan(300);
  return project.json.id;
}

/** Request and approval through the API (the console flow is the spec's own). */
export async function deleteRightAway(page: Page, team: SiteTeam): Promise<void> {
  const asked = await pageApi(page, "POST", deletionPath(team.id), {
    reason: REASON,
    slug: team.slug,
  });
  expect(asked.status, JSON.stringify(asked.json)).toBe(201);
  const approved = await pageApi<{ deletion: Deletion }>(
    page,
    "POST",
    deletionPath(team.id, "/approve"),
    { slug: team.slug },
  );
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  expect(approved.json.deletion.state).toBe("pending_deletion");
}

/**
 * Waits up to `timeoutMs` for `deleted`, failing at once on a halt (with the job's last error).
 * Up to {@link MAX_FAILED_POLLS} failed reads in a row are tolerated. Returns the states seen;
 * `deleting` can pass between two polls when the job finishes within one tick, so the audit trail
 * is the proof that it ran (checked by the caller).
 */
export async function waitForDeleted(
  page: Page,
  teamId: string,
  timeoutMs: number,
): Promise<Set<string>> {
  const seen = new Set<string>();
  const deadline = Date.now() + timeoutMs;
  let failed = 0;
  for (;;) {
    const r = await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId));
    if (r.status === 200) {
      failed = 0;
      const d = r.json.deletion;
      seen.add(d.state);
      const error = d.progress?.lastError?.message ?? "";
      expect(d.progress?.halted ?? null, `${d.slug} halted: ${error}`).toBeNull();
      if (d.state === "deleted") return seen;
      expect(
        Date.now(),
        `${d.slug} still ${d.state} (step ${d.progress?.step ?? "-"}; last error: ${error || "none"})`,
      ).toBeLessThan(deadline);
    } else {
      failed += 1;
      expect(failed, `deletion view of ${teamId} answered ${r.status}`).toBeLessThanOrEqual(
        MAX_FAILED_POLLS,
      );
    }
    await page.waitForTimeout(POLL_MS);
  }
}

export async function auditActions(page: Page, teamId: string): Promise<string[]> {
  const r = await pageApi<{ events: { action: string }[] }>(
    page,
    "GET",
    `/v1/site/audit?teamId=${teamId}&limit=200`,
  );
  expect(r.status, "site audit").toBe(200);
  return r.json.events.map((e) => e.action);
}

/**
 * Leaves a Workspace the spec made in a known state and says what is left, never throwing (an
 * error here would hide the failure that brought the test here). Active: the request is withdrawn
 * (or denied) and the guests removed; it stays for an operator to delete. Pending or deleting:
 * nothing is undone (the deletion finishes on its own), annotated with the step and any halt.
 */
export async function cleanUp(page: Page, teamId: string, guests: readonly string[]) {
  try {
    await settle(page, teamId, guests);
  } catch (err) {
    test.info().annotations.push({ type: "cleanup-failed", description: `${teamId}: ${err}` });
  }
}

async function settle(page: Page, teamId: string, guests: readonly string[]): Promise<void> {
  const d = (await pageApi<{ deletion: Deletion }>(page, "GET", deletionPath(teamId))).json
    .deletion;
  const note = (description: string): void => {
    const where = `${d.slug} (${teamId})`;
    test.info().annotations.push({ type: "leftover", description: `${where}: ${description}` });
  };
  if (d.state === "deleted") return;
  if (d.state === "pending_deletion")
    return note("pending deletion; deletes itself after the grace.");
  if (d.state === "deleting") {
    const p = d.progress;
    return note(
      `deleting at step ${p?.step ?? "-"}, halted ${p?.halted ?? "no"}, last error ` +
        `${p?.lastError?.message ?? "none"}; check it (Confirm after a halt).`,
    );
  }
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
  note("stays active (failed before approval); delete it by hand.");
}
