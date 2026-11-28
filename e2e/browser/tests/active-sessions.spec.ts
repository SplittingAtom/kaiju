import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-851 ac-5: after a conversation the member's sandbox is awake, and the Workspace home
 * (`/admin/team`) lists the session with non-empty CPU and memory; the Site home (`/admin/site`)
 * shows the Workspace's totals. `KAIJU_USER` must be a team admin of the active Workspace and a
 * site admin (as for consoles.spec.ts). Needs metrics-server on the cluster (k3s bundles it).
 * Read-only apart from the one conversation.
 */
const PROMPT = "No tools. Reply with the single word ALPHA.";
const TEAM_KEY = "kaiju.lastTeamId";
/** metrics-server scrapes every 15 s and the server caches 15 s: allow a few refreshes. */
const METRICS_TIMEOUT_MS = 90_000;
const CPU = /\d+\.\d\d of \d+(\.\d+)? cores \(\d+%\)/;
const MEMORY = /\d+(\.\d)? (KB|MB|GB) of \d+(\.\d)? (MB|GB) \(\d+%\)/;

test("a conversation's session shows CPU and memory on the Workspace and Site homes", async ({
  chat,
  page,
}) => {
  await chat.open();
  await chat.ask(PROMPT);

  const { me, team } = await page.evaluate(async (teamKey) => {
    const teamId = window.localStorage.getItem(teamKey);
    const headers: Record<string, string> = teamId ? { "x-kaiju-team": teamId } : {};
    const meRes = await fetch("/v1/me", { headers });
    const meBody = (await meRes.json()) as { user?: { name?: string; email?: string } };
    const teamsRes = await fetch("/v1/me/teams", { headers });
    const teamsBody = (await teamsRes.json()) as {
      activeTeamId?: string | null;
      teams?: { id: string; name: string }[];
    };
    const active = teamId ?? teamsBody.activeTeamId;
    return {
      me: meBody.user?.name || meBody.user?.email || "",
      team: teamsBody.teams?.find((t) => t.id === active)?.name ?? "",
    };
  }, TEAM_KEY);
  expect(me).not.toBe("");
  expect(team).not.toBe("");

  // Workspace home: my row, awake, with CPU and memory against the sandbox limit.
  await page.goto("/admin/team");
  const sessions = page.getByRole("region", { name: "Active sessions" });
  await expect(sessions).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(sessions.getByRole("status", { name: /not available/ })).toHaveCount(0, {
    timeout: METRICS_TIMEOUT_MS,
  });
  const row = sessions
    .getByRole("table", { name: "Active sessions" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: me, exact: true }) });
  await expect(row).toHaveCount(1, { timeout: METRICS_TIMEOUT_MS });
  await expect(row.getByRole("cell").nth(3)).toHaveText(CPU, { timeout: METRICS_TIMEOUT_MS });
  await expect(row.getByRole("cell").nth(4)).toHaveText(MEMORY);
  // No conversation title anywhere in the section.
  const headers = await sessions.getByRole("columnheader").allInnerTexts();
  expect(headers).toEqual(["Member", "Agent", "State", "Started", "CPU", "Memory"]);
  await expect(sessions).toContainText(/session/);

  // Site home: the Workspace's totals, linking to it.
  await page.goto("/admin/site");
  const site = page.getByRole("region", { name: "Active sessions" });
  await expect(site).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  const wsRow = site
    .getByRole("table", { name: "Active sessions by Workspace" })
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: team, exact: true }) });
  await expect(wsRow).toHaveCount(1, { timeout: METRICS_TIMEOUT_MS });
  const cells = wsRow.getByRole("cell");
  await expect(cells.nth(0)).not.toHaveText("0");
  await expect(cells.nth(2)).toHaveText(CPU, { timeout: METRICS_TIMEOUT_MS });
  await expect(cells.nth(3)).toHaveText(MEMORY);
  await expect(site.getByRole("table", { name: "Nodes" }).getByRole("row")).not.toHaveCount(0);
});
