import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi } from "./support/gate5.js";

/**
 * KOBE-993: QuickSetup on the Skills page. The gate1 Owner (KAIJU_USER, a Site admin) turns Setup
 * mode on in Site console > Settings (the banner shows), opens Skills > QuickSetup, picks the
 * Workspace KAIJU_TEAM (a slug; default team1, else the first Workspace that lacks a passing Catalog
 * skill) in the Team column, copies a small Catalog skill
 * into it with the keyboard "Move to..." menu, saves (summary, then results), and checks the
 * Workspace lists it. It then removes the skill from the Team column with the x and saves again,
 * and turns Setup mode off. The finally block withdraws the skill from the Workspace and turns
 * Setup mode off even after a failed step, so the install ends as it began (Setup mode is switched
 * off first when it was already on, and ends off). Spends no model tokens. Run on gate1:
 * `npx playwright test skills-quick-setup`.
 */
const API = "/v1/site/skills/quick-setup";
const SETTINGS = "/admin/site/settings";
const QUICK = "/me/skills/quick-setup";

interface Tile {
  readonly access?: string | null;
  readonly ref: { readonly kind: string; readonly skillId: string };
  readonly name: string;
  readonly verdict: string | null;
  readonly state: string | null;
}
interface Columns {
  readonly catalog: readonly Tile[];
  readonly team: readonly Tile[];
  readonly mine: readonly Tile[];
}
interface Team {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

const setSetupMode = (page: Page, on: boolean) =>
  pageApi(page, "PUT", "/v1/site/settings", { skillsSetupMode: on });

async function columns(page: Page, teamId: string): Promise<Columns> {
  const r = await pageApi<Columns>(page, "GET", `${API}/columns?teamId=${teamId}`);
  expect(r.status).toBe(200);
  return r.json;
}

/** Clicks Save, applies, and returns the dialog's text once the results are shown. */
async function saveAndApply(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save these changes?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  const results = page.getByRole("dialog", { name: "QuickSetup results" });
  await expect(results).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(results.getByText(/^Done:/)).toBeVisible();
  const text = await results.innerText();
  await results.getByRole("button", { name: "Close" }).click();
  await expect(results).toBeHidden();
  return text;
}

test("QuickSetup: copy a Catalog skill into a Workspace, then remove it again", async ({
  page,
}) => {
  test.setTimeout(5 * 60_000);
  await page.goto("/me/skills");
  await expect(page.getByRole("heading", { level: 1, name: /skills/i })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });

  // The teams and columns calls need Setup mode on; read them with it on, then close it again.
  await setSetupMode(page, true);
  const wanted = process.env["KAIJU_TEAM"] ?? "team1";
  const teams = await pageApi<{ teams: Team[] }>(page, "GET", `${API}/teams`);
  // KAIJU_TEAM first, then the other Workspaces: the first that lacks a passing Catalog skill.
  const ordered = [...(teams.json.teams ?? [])].sort(
    (a, b) => Number(b.slug === wanted) - Number(a.slug === wanted),
  );
  let team: Team | undefined;
  let skill: Tile | undefined;
  let inTeam = new Set<string>();
  for (const t of ordered) {
    const cols = await columns(page, t.id);
    const have = new Set(cols.team.map((x) => x.name));
    const lacking = cols.catalog.filter(
      (x) =>
        x.ref.kind === "catalog" &&
        x.verdict === "pass" &&
        (x.state === "active" || x.state === null) &&
        !have.has(x.name),
    );
    // One the server would place: it refuses versions saved before the package format ("legacy").
    let found: Tile | undefined;
    for (const x of lacking) {
      const preview = await pageApi<{ changes?: { refusal?: unknown }[] }>(
        page,
        "POST",
        `${API}/preview`,
        {
          teamId: t.id,
          changes: [{ id: "c1", op: "add", ref: x.ref, to: "team", access: "default_on" }],
        },
      );
      if (preview.status === 200 && !preview.json.changes?.[0]?.refusal) {
        found = x;
        break;
      }
    }
    if (found) {
      team = t;
      skill = found;
      inTeam = have;
      break;
    }
  }
  // Every Workspace has them all: take one installed On by default (the install default) out for
  // the run; the finally block puts it back the same way.
  let restore: { readonly ref: Tile["ref"]; readonly access: string } | null = null;
  if (!team || !skill) {
    const t = ordered.find((x) => x.slug === wanted) ?? ordered[0];
    if (t) {
      const cols = await columns(page, t.id);
      const installed = cols.team.find(
        (x) => x.ref.kind === "team_install" && x.access === "default_on",
      );
      const source = cols.catalog.find((x) => x.name === installed?.name && x.verdict === "pass");
      if (installed && source) {
        const out = await pageApi(page, "POST", `${API}/apply`, {
          teamId: t.id,
          changes: [{ id: "prepare", op: "remove", ref: installed.ref }],
        });
        expect(out.status).toBe(200);
        restore = { ref: source.ref, access: "default_on" };
        team = t;
        skill = source;
        inTeam = new Set(cols.team.map((x) => x.name).filter((n) => n !== source.name));
      }
    }
  }
  await setSetupMode(page, false);
  if (!team || !skill) {
    test.skip(true, "no Workspace lacks a passing Catalog skill");
    return;
  }
  const teamId = team.id;
  const skillName = skill.name;

  try {
    // Setup mode on in Site Settings: the banner shows.
    await page.goto(SETTINGS);
    const form = page.getByRole("form", { name: "Setup mode" });
    await expect(form).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await form.getByRole("checkbox", { name: "Setup mode" }).check();
    await form.getByRole("button", { name: "Save Setup mode" }).click();
    await expect(form.getByText(/Setup mode is on until/)).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await page.goto("/admin/site");
    await expect(page.getByText("Setup mode is on", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });

    // Skills page: the QuickSetup link opens the page.
    await page.goto("/me/skills");
    const link = page.getByRole("link", { name: "QuickSetup", exact: true });
    await expect(link).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    // The page rewrites its own URL (?tab=) while it loads, which can swallow an early click.
    await expect(async () => {
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${QUICK}$`), { timeout: 3_000 });
    }).toPass({ timeout: SHELL_TIMEOUT_MS });
    await expect(page.getByRole("heading", { level: 1, name: "QuickSetup" })).toBeVisible();

    const catalog = page.getByRole("region", { name: "Catalog", exact: true });
    const teamCol = page.getByRole("region", { name: "Team", exact: true });
    await teamCol.getByLabel("Workspace").selectOption(teamId);
    await expect(teamCol.getByText("Choose a Workspace to see its skills.")).toBeHidden();

    // Keyboard: the tile's "Move to..." menu copies it into the Team column.
    const tile = catalog.getByRole("listitem").filter({
      has: page.getByText(skillName, { exact: true }),
    });
    await expect(tile).toHaveCount(1);
    const menuButton = tile.getByRole("button", { name: `Move ${skillName} to…` });
    await menuButton.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: `Move ${skillName} to…` });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Copy to Team" }).click();

    const staged = teamCol.getByRole("listitem").filter({
      has: page.getByText(skillName, { exact: true }),
    });
    await expect(staged).toHaveCount(1);
    await expect(staged.getByText("Pending", { exact: true })).toBeVisible();
    await expect(page.getByText("1 staged change.")).toBeVisible();

    const summary = await saveAndApply(page);
    expect(summary).toContain(skillName);
    await expect
      .poll(async () => (await columns(page, teamId)).team.some((t) => t.name === skillName), {
        timeout: SHELL_TIMEOUT_MS,
      })
      .toBe(true);
    // The columns reload: the tile is in the Workspace and no longer pending.
    const installed = teamCol.getByRole("listitem").filter({
      has: page.getByText(skillName, { exact: true }),
    });
    await expect(installed).toHaveCount(1);
    await expect(installed.getByText("Pending", { exact: true })).toHaveCount(0);

    // Undo: remove it from the Team column with the x, Save.
    await installed.getByRole("button", { name: `Remove ${skillName} from Team` }).click();
    await expect(page.getByText("1 staged change.")).toBeVisible();
    await saveAndApply(page);
    await expect
      .poll(async () => (await columns(page, teamId)).team.some((t) => t.name === skillName), {
        timeout: SHELL_TIMEOUT_MS,
      })
      .toBe(false);
  } finally {
    // Withdraw the skill if a step failed before the removal, then close Setup mode.
    await page.goto("/me/skills").catch(() => undefined);
    await setSetupMode(page, true).catch(() => undefined);
    const now = await columns(page, teamId).catch(() => null);
    const left = now?.team.find((t) => t.name === skillName && !inTeam.has(t.name));
    if (left) {
      await pageApi(page, "POST", `${API}/apply`, {
        teamId: teamId,
        changes: [{ id: "cleanup", op: "remove", ref: left.ref }],
      }).catch(() => undefined);
    }
    if (restore) {
      const back = await columns(page, teamId).catch(() => null);
      if (back && !back.team.some((t) => t.name === skillName)) {
        await pageApi(page, "POST", `${API}/apply`, {
          teamId,
          changes: [
            { id: "restore", op: "add", ref: restore.ref, to: "team", access: restore.access },
          ],
        }).catch(() => undefined);
      }
    }
    await setSetupMode(page, false);
  }

  // Setup mode off through the Settings form: the link is gone.
  await page.goto(SETTINGS);
  await expect(page.getByRole("form", { name: "Setup mode" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(page.getByRole("checkbox", { name: "Setup mode" })).not.toBeChecked();
  await page.goto("/me/skills");
  await expect(page.getByRole("heading", { level: 1, name: /skills/i })).toBeVisible();
  await expect(page.getByRole("link", { name: "QuickSetup", exact: true })).toHaveCount(0);
});
